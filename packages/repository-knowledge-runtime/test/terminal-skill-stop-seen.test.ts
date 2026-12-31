// pli_eab4a2b1: a skill observation that fails is kept with its code and shown, never dropped.
import { mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { withRepositoryKnowledgeWorkerLock } from "@lervo/repository-knowledge-compiler";
import { afterEach, expect, it } from "vitest";

import type { ConvergenceOwnerVerdict } from "../src/convergence-owner-verdict.js";
import {
  OWNER_TURN_STEP_FAILURES_PATH,
  readOwnerTurnStepFailures,
} from "../src/owner-turn-step-failures.js";
import { readSetAsidePrivateRecords } from "../src/private-record-set-aside.js";
import { observeTerminalSkillsUnlessUpgradeWaits } from "../src/terminal-skill-observation.js";
import { TERMINAL_SKILL_QUEUE } from "../src/terminal-skill-queue.js";
import type { KeptFindings, KnowledgeWorkerCycleInput } from "../src/worker-cycle-contract.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const STATE = ".lervo/state/knowledge";
const BROKEN = `${TERMINAL_SKILL_QUEUE}/evt_${"0".repeat(24)}.json`;
const broken = '{"broken';

/** A host that does not own convergence observes skills too, and runs no longer stage after it. */
const waiting = {
  role: "waiting_owner",
  reason: "convergence_owner_elsewhere",
  mode: "standalone",
  hostHash: null,
  hostLabel: null,
  holder: null,
  validUntil: null,
  wakeAt: null,
  grantedAt: null,
  yieldUntil: null,
  observedAt: "2026-12-26T00:00:00.000Z",
} as ConvergenceOwnerVerdict;

/** A queue record that does not read, in a checkout where nothing can be moved aside. */
async function stopped() {
  const f = await fixture(false);
  fixtures.push(f);
  await mkdir(resolve(f.root, TERMINAL_SKILL_QUEUE), { recursive: true, mode: 0o700 });
  await writeFile(resolve(f.root, BROKEN), broken);
  const before = new Date(Date.now() - 60_000);
  await utimes(resolve(f.root, BROKEN), before, before);
  await writeFile(resolve(f.root, STATE, "set-aside"), "");
  const input: KnowledgeWorkerCycleInput = {
    storage: f.storage,
    workerId: "resident",
    provider: "claude",
    executable: f.executable,
    admissionDirectory: f.admissionDirectory,
    owner: async () => waiting,
  };
  return { root: f.root, input, cycle: () => runAutonomousKnowledgeWorker(input) };
}

it("keeps why the queue stopped until a later cycle reads it", { timeout: 60_000 }, async () => {
  const { root, cycle } = await stopped();
  // The cycle goes on, and each failed run counts.
  for (const failures of [1, 2]) {
    const result = await cycle();
    expect(result.status).toBe("waiting_owner");
    expect(result).not.toHaveProperty("terminalSkillsUnkept");
    expect(await readOwnerTurnStepFailures(root)).toEqual({
      status: "read",
      failures: [
        expect.objectContaining({
          step: "terminal_skills",
          code: expect.stringContaining("EEXIST"),
          failures,
        }),
      ],
    });
  }
  expect(await readFile(resolve(root, BROKEN), "utf8")).toBe(broken);

  // A cycle that finds the lock held observed nothing, so it neither adds to nor clears the failure.
  const kept = await readOwnerTurnStepFailures(root);
  await withRepositoryKnowledgeWorkerLock(root, "knowledge_cycle", cycle);
  expect(await readOwnerTurnStepFailures(root)).toEqual(kept);

  await rm(resolve(root, STATE, "set-aside"));
  await cycle();
  expect(await readOwnerTurnStepFailures(root)).toEqual({ status: "read", failures: [] });
  expect(await readSetAsidePrivateRecords(root, new Date())).toEqual([
    expect.objectContaining({ path: BROKEN, reason: "json" }),
  ]);
});

it(
  "says in the cycle's own outcome why the failure could not be kept",
  { timeout: 60_000 },
  async () => {
    const { root, cycle } = await stopped();
    // A directory where the record goes, so nothing can take its place.
    await mkdir(resolve(root, OWNER_TURN_STEP_FAILURES_PATH, "in-the-way"), { recursive: true });
    expect(await cycle()).toMatchObject({
      status: "waiting_owner",
      terminalSkillsUnkept: expect.stringMatching(/\(step EEXIST.*\)$/u),
    });
  },
);

it("says that the worker lock failed, and goes on", { timeout: 60_000 }, async () => {
  const { root, input, cycle } = await stopped();
  // An owner that names no process, past the time a writer may take to finish its line.
  const lock = resolve(root, ".lervo/state/knowledge-worker.lock");
  await writeFile(lock, "nobody\n");
  const before = new Date(Date.now() - 60_000);
  await utimes(lock, before, before);
  const kept: KeptFindings = {};
  expect(await observeTerminalSkillsUnlessUpgradeWaits(input, kept)).toBe(true);
  expect(kept.terminalSkillsUnkept).toBe(
    "The knowledge worker lock owner is invalid. (worker lock)",
  );
  // The owner-turn work after it needs the same lock (ADR-1149), so the cycle ends with that error.
  await expect(cycle()).rejects.toThrow("The knowledge worker lock owner is invalid.");
});
