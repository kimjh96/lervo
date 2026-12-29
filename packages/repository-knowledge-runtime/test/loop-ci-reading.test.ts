import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProjectStorage } from "@lervo/project-storage";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { startAutonomousKnowledgeWorker } from "../src/loop.js";
import { runOwnerRuleCiReading } from "../src/owner-rule-ci-reading.js";
import { runResidentCycle } from "../src/resident-cycle.js";

// ADR-0962: the CI runs of the day's rule report are read while a cycle waits or works, and the end
// of the reading brings one more cycle. Each cycle's end arms the next reading, and a stop waits for
// the one that runs, so no reading writes into a checkout its resident has left.
vi.mock("../src/resident-cycle.js", async (original) => ({
  ...(await original<typeof import("../src/resident-cycle.js")>()),
  runResidentCycle: vi.fn(),
}));
vi.mock("../src/owner-rule-ci-reading.js", () => ({
  ownerRuleCiReadingDueAt: vi.fn(async (_root: string, now: number) => now),
  runOwnerRuleCiReading: vi.fn(),
}));
vi.mock("../src/resident-memory-canon.js", () => ({
  startResidentMemoryCanon: () => ({ run: vi.fn(), arm: vi.fn(), settled: async () => undefined }),
}));
vi.mock("../src/resident-memory-ground.js", () => ({
  startResidentMemoryGround: () => ({ run: vi.fn(), arm: vi.fn(), settled: async () => undefined }),
}));
vi.mock("../src/resident-decision-comparison.js", () => ({
  startResidentDecisionComparison: () => ({
    run: vi.fn(),
    arm: vi.fn(),
    hurry: vi.fn(),
    settled: async () => undefined,
  }),
}));
vi.mock("@lervo/repository-registry", async (original) => ({
  ...(await original<typeof import("@lervo/repository-registry")>()),
  readRepositoryHold: vi.fn(async () => null),
}));
vi.mock("../src/resident-health.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/resident-health.js")>()),
  recordKnowledgeResidentHealth: vi.fn(async () => undefined),
}));
vi.mock("../src/resident-cycle-state.js", () => ({
  readResidentCycleState: vi.fn(async () => null),
  writeResidentCycleState: vi.fn(async () => undefined),
}));

let root: string;
const savedUserState = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lervo-loop-ci-reading-"));
  process.env.LERVO_USER_STATE_DIRECTORY = join(root, "user-state");
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  if (savedUserState === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = savedUserState;
  rmSync(root, { recursive: true, force: true });
});

/** Real time `waitUntil` gives the worker's file and database I/O, which a loaded runner slows. */
const REAL_WAIT_MILLISECONDS = 10_000;

/**
 * Waits in real time, without moving the fake clock, until `done` holds. A fixed number of turns
 * of the event loop was not enough on a loaded CI runner, so the count a check saw varied.
 */
async function waitUntil(done: () => boolean) {
  const deadline = performance.now() + REAL_WAIT_MILLISECONDS;
  while (!done()) {
    if (performance.now() > deadline) throw new Error("The worker did not reach the state.");
    await new Promise((resolve) => setImmediate(resolve));
  }
}

it("reads while the first cycle still waits for its slot, then runs the cycle that needs it", async () => {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  const state = join(root, ".lervo/state/knowledge");
  mkdirSync(state, { recursive: true });
  let endCycle = () => undefined as void;
  vi.mocked(runResidentCycle).mockImplementation(
    () =>
      new Promise((resolve) => {
        endCycle = () =>
          resolve({
            state: {
              schemaVersion: 1,
              fingerprint: null,
              lastCycleAt: new Date().toISOString(),
              lastResult: "waiting",
              lastFailure: null,
              idleStreak: 1,
            },
            earliestAvailableAt: null,
            observedAt: Date.now(),
            outcome: { kind: "skipped" },
          });
      }),
  );
  let endReading = () => undefined as void;
  vi.mocked(runOwnerRuleCiReading)
    .mockResolvedValueOnce({ status: "settled", asked: 2, stored: 1 })
    .mockImplementation(
      () =>
        new Promise((resolve) => {
          endReading = () => resolve({ status: "stopped" });
        }),
    );
  const failures: unknown[] = [];
  const stop = startAutonomousKnowledgeWorker({
    storage: {
      paths: { repositoryRoot: root, knowledgeState: state },
      manifest: { projectId: "prj_fixture" },
    } as unknown as ProjectStorage,
    workerId: "resident",
    provider: "claude",
    admissionDirectory: join(root, "admission"),
    subscribe: () => () => undefined,
    onFailure: (error) => void failures.push(error),
  });
  const cycles = () => vi.mocked(runResidentCycle).mock.calls.length;
  const readings = () => vi.mocked(runOwnerRuleCiReading).mock.calls.length;
  try {
    await vi.advanceTimersByTimeAsync(0);
    await waitUntil(() => cycles() === 1);
    await vi.advanceTimersByTimeAsync(90_000);
    await waitUntil(() => readings() === 1);
    // The cycle has not ended, and the reading did.
    expect(cycles()).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    endCycle();
    await waitUntil(() => {
      void vi.advanceTimersByTimeAsync(1_000);
      return cycles() === 2;
    });
    expect(readings()).toBe(1);
    endCycle();
    await waitUntil(() => {
      void vi.advanceTimersByTimeAsync(1_000);
      return readings() === 2;
    });
    expect(failures).toEqual([]);
  } finally {
    let ended = false;
    const stopped = stop().then(() => void (ended = true));
    endCycle();
    for (let turn = 0; turn < 200; turn++) await new Promise((resolve) => setImmediate(resolve));
    const endedBefore = ended;
    endReading();
    await stopped;
    expect(endedBefore).toBe(false);
  }
});
