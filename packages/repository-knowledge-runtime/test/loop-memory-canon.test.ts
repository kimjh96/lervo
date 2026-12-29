import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProjectStorage } from "@lervo/project-storage";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { checkAgentMemoryAgainstCanon } from "../src/agent-memory-canon.js";
import { startAutonomousKnowledgeWorker } from "../src/loop.js";
import { runResidentCycle } from "../src/resident-cycle.js";

// ADR-0973: agents' memory is checked while a cycle waits or works. Each cycle's end arms the next
// pass, and a stop waits for the one that runs, so no pass writes for a resident that has left.
vi.mock("../src/resident-cycle.js", async (original) => ({
  ...(await original<typeof import("../src/resident-cycle.js")>()),
  runResidentCycle: vi.fn(),
}));
vi.mock("../src/resident-ci-reading.js", () => ({
  startResidentCiReading: () => ({ run: vi.fn(), arm: vi.fn(), settled: async () => undefined }),
}));
vi.mock("../src/resident-memory-ground.js", () => ({
  startResidentMemoryGround: () => ({ run: vi.fn(), arm: vi.fn(), settled: async () => undefined }),
}));
vi.mock("../src/agent-memory-canon.js", () => ({ checkAgentMemoryAgainstCanon: vi.fn() }));
vi.mock("@lervo/project-storage", async (original) => ({
  ...(await original<typeof import("@lervo/project-storage")>()),
  openKnowledgeStoreStorage: vi.fn(async () => ({ close: async () => undefined })),
}));
vi.mock("../src/knowledge-store-writability.js", async (original) => ({
  ...(await original<typeof import("../src/knowledge-store-writability.js")>()),
  agentMemoryWritable: () => true,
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
  root = mkdtempSync(join(tmpdir(), "lervo-loop-memory-canon-"));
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

it("checks while the first cycle still waits for its slot, again after a cycle, and is waited for by a stop", async () => {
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
  const settled = {
    ...{ checked: 1, held: 0, released: 0, failed: 0, calls: 1, noGap: 0, due: 0, waiting: 0 },
    ...{ oneRuleCalls: 0, oneRuleEntries: 0, unanswered: 0 },
    ...{ suspected: 0, confirmed: 0, cleared: 0 },
    ended: "none_due" as const,
    deferral: null,
  };
  let endCheck = () => undefined as void;
  const signals: AbortSignal[] = [];
  vi.mocked(checkAgentMemoryAgainstCanon)
    .mockResolvedValueOnce(settled)
    .mockImplementation((context) => {
      signals.push(context.signal);
      return new Promise((resolve) => {
        endCheck = () => resolve({ ...settled, ended: "stopped" });
      });
    });
  const onMemoryCheck = vi.fn();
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
    onMemoryCheck,
  });
  const cycles = () => vi.mocked(runResidentCycle).mock.calls.length;
  const checks = () => vi.mocked(checkAgentMemoryAgainstCanon).mock.calls.length;
  try {
    await vi.advanceTimersByTimeAsync(0);
    await waitUntil(() => cycles() === 1);
    await vi.advanceTimersByTimeAsync(90_000);
    await waitUntil(() => onMemoryCheck.mock.calls.length === 1);
    expect(onMemoryCheck).toHaveBeenCalledWith(settled);
    // The cycle has not ended, and the check did.
    expect(cycles()).toBe(1);
    expect(checks()).toBe(1);
    endCycle();
    await waitUntil(() => {
      void vi.advanceTimersByTimeAsync(1_000);
      return checks() === 2;
    });
    expect(failures).toEqual([]);
  } finally {
    let ended = false;
    const stopped = stop().then(() => void (ended = true));
    endCycle();
    for (let turn = 0; turn < 200; turn++) await new Promise((resolve) => setImmediate(resolve));
    const endedBefore = ended;
    endCheck();
    await stopped;
    expect(signals[0]?.aborted).toBe(true);
    expect(endedBefore).toBe(false);
  }
});
