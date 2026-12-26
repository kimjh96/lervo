import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { observeProcessCost } from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import { AGENT_MEMORY_QUEUE } from "../src/agent-memory-queue.js";
import type { ConvergenceOwnerVerdict } from "../src/convergence-owner-verdict.js";
import { INSTRUCTION_CAPTURE_QUEUE_ROOT } from "../src/instruction-capture-queue.js";
import { readMaintenanceObservation } from "../src/maintenance-observation.js";
import { nonOwnerCapturePending, WAITING_OWNER_REASON } from "../src/non-owner-cycle.js";
import { PRACTICE_ROOT } from "../src/practice-store.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const waiting: ConvergenceOwnerVerdict = {
  role: "waiting_owner",
  reason: "convergence_owner_elsewhere",
  mode: "hub",
  hostHash: `sha256:${"1".repeat(64)}`,
  hostLabel: "mac",
  holder: {
    hostHash: `sha256:${"2".repeat(64)}`,
    label: "wsl",
    generation: 3,
    expiresAt: null,
  },
  validUntil: null,
  wakeAt: null,
  grantedAt: null,
  yieldUntil: null,
  observedAt: new Date().toISOString(),
} as ConvergenceOwnerVerdict;

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

it(
  "runs no scan, lint, staleness or lifecycle write on a non-owner and names the holder (ADR-0597)",
  { timeout: 120_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    const observer = observeProcessCost();
    let result: Awaited<ReturnType<typeof runAutonomousKnowledgeWorker>>;
    try {
      result = await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: "non-owner",
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        owner: async () => waiting,
      });
      const scopes = Object.keys(observer.snapshot().scopes);
      expect(scopes.filter((scope) => scope.split("/").includes("scan"))).toEqual([]);
      expect(scopes).not.toContain("owner_turns");
    } finally {
      observer.close();
    }
    expect(result).toMatchObject({
      status: "waiting_owner",
      owner: { holder: { label: "wsl" } },
      convergence: { debtCounts: null, reason: WAITING_OWNER_REASON },
      // Nothing is queued and no Hub transport is configured, so no owner-turn work ran.
      ownerTurns: null,
    });
    const state = resolve(f.root, ".lervo/state/knowledge");
    expect(await exists(resolve(state, "document-staleness.json"))).toBe(false);
    expect(await exists(resolve(state, "document-lifecycle.json"))).toBe(false);
    // The observation names the holder through its owner fields, with no debt of its own.
    expect(await readMaintenanceObservation(f.root, f.storage.manifest.projectId)).toMatchObject({
      source: "inspection",
      ownerGeneration: 3,
      ownerHostHash: waiting.hostHash,
      status: { debtCounts: null, reason: WAITING_OWNER_REASON },
    });
    // The non-owner records no convergence obligation of its own.
    expect(
      f.storage.events
        .list({ limit: 1_000 })
        .some((event) => event.type.startsWith("repository.knowledge.")),
    ).toBe(false);
  },
);

it("does no owner-turn work on a non-owner with nothing queued (ADR-0694)", async () => {
  const f = await fixture(true);
  fixtures.push(f);
  const result = await runAutonomousKnowledgeWorker({
    storage: f.storage,
    workerId: "non-owner",
    provider: "claude",
    executable: f.executable,
    admissionDirectory: f.admissionDirectory,
    owner: async () => waiting,
  });
  // No owner turn is queued, and no Hub exchange is left to run, so nothing runs.
  expect(result).toMatchObject({ status: "waiting_owner", ownerTurns: null });
});

it("counts every practice state the practice stage still acts on", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-non-owner-practice-"));
  try {
    const practice = async (value: Record<string, unknown[]>) => {
      await mkdir(resolve(root, PRACTICE_ROOT), { recursive: true, mode: 0o700 });
      await writeFile(
        resolve(root, PRACTICE_ROOT, "state.json"),
        JSON.stringify({
          schemaVersion: 1,
          works: [],
          evidence: [],
          candidates: [],
          generated: [],
          shapes: [],
          assessed: [],
          funnel: [],
          ...value,
        }),
        { mode: 0o600 },
      );
    };
    expect(await nonOwnerCapturePending(root)).toBe(false);
    await practice({});
    expect(await nonOwnerCapturePending(root)).toBe(false);
    // An accepted candidate still waits for its commit and its 7-day expiry.
    await practice({ candidates: [{ candidateId: "c1", state: "reviewed_accepted" }] });
    expect(await nonOwnerCapturePending(root)).toBe(true);
    // A generated skill's usage is assessed daily on this host.
    await practice({ generated: [{ candidateId: "c1", resumeAt: null }] });
    expect(await nonOwnerCapturePending(root)).toBe(true);
    // A settled candidate needs nothing more.
    await practice({ candidates: [{ candidateId: "c1", state: "rejected" }] });
    expect(await nonOwnerCapturePending(root)).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("starts the capture step when a queue cannot be read, so that step keeps the failure", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-unreadable-queue-"));
  try {
    for (const queue of [INSTRUCTION_CAPTURE_QUEUE_ROOT, AGENT_MEMORY_QUEUE]) {
      const path = resolve(root, queue);
      await mkdir(resolve(path, ".."), { recursive: true });
      await writeFile(path, "not a folder");
      expect(await nonOwnerCapturePending(root)).toBe(true);
      await rm(path);
      expect(await nonOwnerCapturePending(root)).toBe(false);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
