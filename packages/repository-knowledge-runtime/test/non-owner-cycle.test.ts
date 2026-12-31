import { access, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { observeProcessCost } from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import type { ConvergenceOwnerVerdict } from "../src/convergence-owner-verdict.js";
import { readMaintenanceObservation } from "../src/maintenance-observation.js";
import { WAITING_OWNER_REASON } from "../src/non-owner-cycle.js";
import {
  readTurnJudgments,
  writeTurnJudgments,
  type TurnJudgmentEntry,
} from "../src/owner-rule-turn-judgments.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";

// The judge itself is another module's contract; here it answers at once, with no provider.
vi.mock("../src/owner-rule-turn-rejudge-drain.js", async (original) => {
  const actual = await original<typeof import("../src/owner-rule-turn-rejudge-drain.js")>();
  const drain: typeof actual.drainOwnerRuleTurnRejudges = (context) =>
    actual.drainOwnerRuleTurnRejudges(context, {
      rules: async () => [
        {
          ruleId: "rule_a",
          contentHash: "sha256:a",
          text: "Owner rule rule_a:\n# Korean\n\nKorean.",
        },
      ],
      ask: async () => ({
        status: "answered",
        value: { schemaVersion: 1, kept: [0], notJudgeable: [], violated: [] },
      }),
    });
  return { ...actual, drainOwnerRuleTurnRejudges: drain };
});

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
      expect(scopes).toContain("owner_turns");
    } finally {
      observer.close();
    }
    expect(result).toMatchObject({
      status: "waiting_owner",
      owner: { holder: { label: "wsl" } },
      convergence: { debtCounts: null, reason: WAITING_OWNER_REASON },
      // Its own owner-turn work ran, and found nothing due.
      ownerTurns: { instructionCapture: { status: "idle" } },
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

it(
  "judges a turn its Stop left unchecked, with nothing queued (ADR-1149)",
  { timeout: 120_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    const now = new Date();
    const path = resolve(f.root, "session.jsonl");
    const message = {
      type: "assistant",
      message: { id: "m1", model: "m", content: [{ type: "text", text: "Done." }] },
    };
    const line = `${JSON.stringify(message)}\n`;
    await writeFile(path, line);
    const left: TurnJudgmentEntry = {
      turnKey: "t1",
      at: now.toISOString(),
      updatedAt: now.toISOString(),
      agentId: null,
      sessionDigest: "s",
      turnDigest: "d0",
      provider: "claude",
      judge: null,
      status: "unchecked",
      reason: "timeout",
      rules: [],
      violations: [],
      transcript: { path, start: 0, end: line.length },
    };
    await writeTurnJudgments(f.root, [left], { now, waitMs: 1_000 });
    const result = await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "non-owner",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      owner: async () => waiting,
    });
    expect(result).toMatchObject({
      status: "waiting_owner",
      ownerTurns: { turnJudgment: { judgedTurns: 1 } },
    });
    expect(await readTurnJudgments(f.root, new Date())).toEqual([
      expect.objectContaining({ turnKey: "t1", status: "judged" }),
    ]);
  },
);
