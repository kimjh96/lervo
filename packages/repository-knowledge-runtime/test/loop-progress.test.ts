import type { ProjectStorage } from "@lervo/project-storage";
import { readRepositoryHold } from "@lervo/repository-registry";
import { withProcessCostScope, type KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ConvergenceContinuity } from "../src/convergence-continuity.js";
import { TURN_IN_FLIGHT_MILLISECONDS } from "../src/cycle-turn-wait.js";
import { CONVERGENCE_CALLS_PER_TURN } from "../src/convergence-turn-calls.js";
import { FRESHNESS_PREPARATION_CALLS_PER_TURN } from "../src/freshness-preparation.js";
import { acquireFullCycleAdmission, onHeldAdmissionSignal } from "../src/full-cycle-admission.js";
import { startAutonomousKnowledgeWorker } from "../src/loop.js";
import type { KnowledgeWorkerCycleOutcome } from "../src/worker-cycle-contract.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";

// Only the loop's own order and timers are under test, so every effect it calls is a fake and no
// real file, socket or Git call runs beside the fake clock.
vi.mock("../src/worker.js", () => ({ runAutonomousKnowledgeWorker: vi.fn() }));
vi.mock("../src/resident-cycle.js", async (original) => ({
  ...(await original<typeof import("../src/resident-cycle.js")>()),
  runResidentCycle: vi.fn(async (input: { runFull(): Promise<unknown> }) => ({
    state: {
      schemaVersion: 1,
      fingerprint: null,
      lastCycleAt: new Date().toISOString(),
      lastResult: "waiting",
      idleStreak: 1,
    },
    earliestAvailableAt: null,
    observedAt: Date.now(),
    outcome: { kind: "completed", result: await input.runFull() },
  })),
}));
vi.mock("../src/full-cycle-admission.js", async (original) => ({
  ...(await original<typeof import("../src/full-cycle-admission.js")>()),
  acquireFullCycleAdmission: vi.fn(async () => ({ release: async () => undefined })),
}));
vi.mock("@lervo/repository-registry", async (original) => ({
  ...(await original<typeof import("@lervo/repository-registry")>()),
  readRepositoryHold: vi.fn(async () => null),
}));
vi.mock("../src/resident-health.js", async (original) => ({
  ...(await original<typeof import("../src/resident-health.js")>()),
  recordKnowledgeResidentHealth: vi.fn(async () => undefined),
}));
vi.mock("../src/resident-cycle-state.js", () => ({
  readResidentCycleState: vi.fn(async () => null),
  writeResidentCycleState: vi.fn(async () => undefined),
}));
vi.mock("../src/retention-only-slice.js", () => ({
  runRetentionOnlySlice: vi.fn(async () => ({ kind: "held" as const })),
}));
vi.mock("../src/held-presence.js", async (original) => ({
  ...(await original<typeof import("../src/held-presence.js")>()),
  heldRepositoryPresence: vi.fn(() => ({
    presence: {},
    token: async () => "presence-fixture",
    release: async () => undefined,
  })),
}));
const watches = vi.hoisted(() => [] as { paths: readonly string[]; notify: () => void }[]);
vi.mock("../src/resident-file-watch.js", () => ({
  watchFiles: vi.fn((paths: readonly string[], notify: () => void) => {
    watches.push({ paths, notify });
    return { stop: () => undefined, unwatched: [] };
  }),
}));

const MINUTE = 60_000;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.mocked(runAutonomousKnowledgeWorker).mockReset();
  watches.length = 0;
});

/** Starts a resident that refreshes health each minute and keeps how long it had been still. */
function resident(
  continuity?: ConvergenceContinuity,
  options: Partial<Parameters<typeof startAutonomousKnowledgeWorker>[0]> = {},
) {
  const still: number[] = [];
  const stop = startAutonomousKnowledgeWorker({
    storage: {
      paths: { repositoryRoot: "/fixture" },
      manifest: { projectId: "prj_fixture" },
    } as unknown as ProjectStorage,
    workerId: "resident",
    provider: "codex",
    subscribe: () => () => undefined,
    refreshHealth: async (movedAt) => void still.push(Date.now() - movedAt.getTime()),
    projectionMaximumAgeMilliseconds: MINUTE,
    onFailure: () => undefined,
    ...(continuity === undefined ? {} : { continuity }),
    ...options,
  });
  return { still, stop };
}

const done: KnowledgeWorkerCycleOutcome = {
  status: "processed",
  outcomes: [],
  convergence: { state: "idle" } as KnowledgeConvergenceStatus,
};

it("runs a cycle that gave way again after a minute, and a finished one only on a change (ADR-1048)", async () => {
  vi.mocked(runAutonomousKnowledgeWorker).mockResolvedValue(done).mockResolvedValueOnce({
    status: "busy",
    reason: "knowledge_cycle_yielded_to_upgrade",
  });
  const { stop } = resident();
  try {
    await vi.advanceTimersByTimeAsync(MINUTE - 1_000);
    expect(runAutonomousKnowledgeWorker).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(runAutonomousKnowledgeWorker).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(runAutonomousKnowledgeWorker).toHaveBeenCalledTimes(2);
  } finally {
    await stop();
  }
});

it("tells an unread repository hold as that, not as a failed cycle, and keeps no local base", async () => {
  vi.mocked(runAutonomousKnowledgeWorker).mockResolvedValue(done);
  const unread = new Error("the hold does not read");
  vi.mocked(readRepositoryHold).mockRejectedValue(unread);
  const failures: unknown[][] = [];
  const keepLocalBase = vi.fn(async () => undefined);
  const { stop } = resident(undefined, {
    ownership: { observe: async () => ({ role: "owner" }) } as never,
    keepLocalBase,
    onFailure: (...failure) => failures.push(failure),
  });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(runAutonomousKnowledgeWorker).toHaveBeenCalledTimes(1);
    expect(failures).toContainEqual([unread, "repository_hold"]);
    expect(failures.map(([, subject]) => subject)).not.toContain("convergence");
    expect(keepLocalBase).not.toHaveBeenCalled();
  } finally {
    vi.mocked(readRepositoryHold).mockReset().mockResolvedValue(null);
    await stop();
  }
});

it("runs a cycle that only prepared again after a minute (ADR-1061)", async () => {
  vi.mocked(runAutonomousKnowledgeWorker)
    .mockResolvedValue(done)
    .mockResolvedValueOnce({ ...done, onlyPrepared: true });
  const { stop } = resident();
  try {
    await vi.advanceTimersByTimeAsync(MINUTE + 1_000);
    expect(runAutonomousKnowledgeWorker).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(runAutonomousKnowledgeWorker).toHaveBeenCalledTimes(2);
  } finally {
    await stop();
  }
});

it("gives a turn one shared call and convergence the calls of a whole batch (ADR-0978)", async () => {
  vi.mocked(runAutonomousKnowledgeWorker).mockResolvedValue(done);
  const { stop } = resident();
  try {
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(runAutonomousKnowledgeWorker).toHaveBeenCalledWith(
      expect.objectContaining({
        maximumProviderCallsPerTurn: 1,
        maximumConvergenceCallsPerTurn: CONVERGENCE_CALLS_PER_TURN,
        maximumFreshnessPreparationCallsPerTurn: FRESHNESS_PREPARATION_CALLS_PER_TURN,
      }),
    );
  } finally {
    await stop();
  }
});

it("bounds the cycle's hold of the slot from its admission on (ADR-0982)", async () => {
  let finish!: () => void;
  let cycle!: Parameters<typeof runAutonomousKnowledgeWorker>[0];
  vi.mocked(runAutonomousKnowledgeWorker).mockImplementation((input) => {
    cycle = input;
    return new Promise((resolve) => (finish = () => resolve(done)));
  });
  vi.mocked(acquireFullCycleAdmission).mockImplementationOnce(
    async () =>
      ({
        contended: async () => true,
        preempted: async () => false,
        release: async () => undefined,
      }) as unknown as Awaited<ReturnType<typeof acquireFullCycleAdmission>>,
  );
  let signals = 0;
  const unlisten = onHeldAdmissionSignal(() => (signals += 1));
  const { stop } = resident();
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(await cycle.mustYield!()).toBe(false);
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    expect(await cycle.mustYield!()).toBe(true);
    expect(await cycle.yieldToUpgrade!()).toBe(false);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(await cycle.yieldToUpgrade!()).toBe(true);
    expect(await cycle.abandonCall!()).toBe(false);
    expect(cycle.yieldReason!()).toBe("knowledge_cycle_yielded_to_waiting_repository");
    expect(signals).toBeGreaterThan(0);
    // ADR-1205: a document check that has read the repository still asks about what it found.
    const askingEnds = cycle.beginAsking!();
    expect([await cycle.mustYield!(), await cycle.yieldToUpgrade!()]).toEqual([false, false]);
    askingEnds();
    expect([await cycle.mustYield!(), await cycle.yieldToUpgrade!()]).toEqual([true, true]);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    signals = 0;
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(signals).toBe(0);
  } finally {
    unlisten();
    finish();
    await stop();
  }
});

it("sends no signal for a hold that ended before its bound (ADR-0982)", async () => {
  let signals = 0;
  const unlisten = onHeldAdmissionSignal(() => (signals += 1));
  let finish!: () => void;
  vi.mocked(runAutonomousKnowledgeWorker).mockImplementationOnce(
    () => new Promise((resolve) => (finish = () => resolve(done))),
  );
  const { stop } = resident();
  try {
    await vi.advanceTimersByTimeAsync(MINUTE);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    // The resident is gone, so only the ended hold could still send one.
    await stop();
    signals = 0;
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(signals).toBe(0);
  } finally {
    unlisten();
    finish();
    await stop();
  }
});

it("moves with a long cycle's boundaries, stands still between them, and moves once it ended", async () => {
  let boundary!: () => void;
  let finish!: () => void;
  vi.mocked(runAutonomousKnowledgeWorker).mockImplementation(({ onBoundary }) => {
    boundary = onBoundary!;
    return new Promise((resolve) => (finish = () => resolve(done)));
  });
  const { still, stop } = resident();
  try {
    await vi.advanceTimersByTimeAsync(5 * MINUTE + 1_000);
    expect(still.at(-1)).toBeGreaterThan(3 * MINUTE);
    boundary();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(still.at(-1)).toBeLessThanOrEqual(MINUTE);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(still.at(-1)).toBeGreaterThan(3 * MINUTE);
    finish();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(still.at(-1)).toBe(0);
  } finally {
    finish();
    await stop();
  }
});

it("moves while its cycle waits behind other repositories, and stands still once admitted and stuck", async () => {
  let admit!: () => void;
  vi.mocked(acquireFullCycleAdmission).mockImplementationOnce(({ onWait, signal }) => {
    onWait!();
    return new Promise((resolve, reject) => {
      admit = () =>
        resolve({ release: async () => undefined } as Awaited<
          ReturnType<typeof acquireFullCycleAdmission>
        >);
      signal?.addEventListener("abort", () => reject(new Error("stopped")));
    });
  });
  let finish!: () => void;
  vi.mocked(runAutonomousKnowledgeWorker).mockImplementation(
    () => new Promise((resolve) => (finish = () => resolve(done))),
  );
  const { still, stop } = resident();
  try {
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(runAutonomousKnowledgeWorker).not.toHaveBeenCalled();
    expect(still.length).toBeGreaterThan(2);
    expect(Math.max(...still)).toBe(0);
    admit();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(runAutonomousKnowledgeWorker).toHaveBeenCalledTimes(1);
    expect(still.at(-1)).toBeGreaterThan(3 * MINUTE);
  } finally {
    finish();
    await stop();
  }
});

it("stands still with a continuity turn that is stuck outside a cycle", async () => {
  vi.mocked(runAutonomousKnowledgeWorker).mockResolvedValue(done);
  let release!: () => void;
  const stuck = new Promise<void>((resolve) => (release = resolve));
  const turn = vi.fn(async () => {
    if (turn.mock.calls.length > 1) await stuck;
    return { status: "reconciled", state: { nextReconcileAt: null } };
  });
  const { still, stop } = resident({
    inputPaths: () => ["/fixture/policy.json"],
    turn,
  } as unknown as ConvergenceContinuity);
  try {
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(still.at(-1)).toBe(0);
    for (const watch of watches) if (watch.paths.includes("/fixture/policy.json")) watch.notify();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(turn).toHaveBeenCalledTimes(2);
    expect(still.at(-1)).toBeGreaterThan(3 * MINUTE);
  } finally {
    release();
    await stop();
  }
});

it("works alone: the continuity turn in flight ends first, and one asked for meanwhile comes after", async () => {
  const order: string[] = [];
  let admit!: () => void;
  vi.mocked(acquireFullCycleAdmission).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        admit = () =>
          resolve({ release: async () => undefined } as Awaited<
            ReturnType<typeof acquireFullCycleAdmission>
          >);
      }),
  );
  let finish!: () => void;
  vi.mocked(runAutonomousKnowledgeWorker).mockImplementationOnce(() => {
    order.push("cycle");
    return new Promise((resolve) => (finish = () => resolve(done)));
  });
  let release!: () => void;
  const turn = vi.fn(async () => {
    order.push("turn");
    if (turn.mock.calls.length === 2) await new Promise<void>((resolve) => (release = resolve));
    return { status: "reconciled", state: { nextReconcileAt: null } };
  });
  const { stop } = resident({
    inputPaths: () => ["/fixture/policy.json"],
    turn,
  } as unknown as ConvergenceContinuity);
  const inputChanged = () => {
    for (const watch of watches) if (watch.paths.includes("/fixture/policy.json")) watch.notify();
  };
  try {
    await vi.advanceTimersByTimeAsync(0);
    // The cycle waits for its slot, and an input changes just before it is admitted.
    inputChanged();
    await vi.advanceTimersByTimeAsync(0);
    admit();
    await vi.advanceTimersByTimeAsync(TURN_IN_FLIGHT_MILLISECONDS / 2);
    expect(order).toEqual(["turn", "turn"]);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["turn", "turn", "cycle"]);
    inputChanged();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(order).toEqual(["turn", "turn", "cycle"]);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["turn", "turn", "cycle", "turn"]);
  } finally {
    finish();
    await stop();
  }
});

// ADR-0960: the slot's reader learns the step from the holder itself.
it("records the step its admitted cycle is in while the cycle runs", async () => {
  const recordStep = vi.fn(async () => undefined);
  vi.mocked(acquireFullCycleAdmission).mockResolvedValueOnce({
    release: async () => undefined,
    recordStep,
  } as unknown as Awaited<ReturnType<typeof acquireFullCycleAdmission>>);
  let finish!: () => void;
  vi.mocked(runAutonomousKnowledgeWorker).mockImplementation(() =>
    withProcessCostScope(
      "owner_turns",
      () => new Promise((resolve) => (finish = () => resolve(done))),
    ),
  );
  const { stop } = resident();
  try {
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(recordStep.mock.calls).toEqual([[{ name: "owner_turns", since: expect.any(Number) }]]);
  } finally {
    finish();
    await stop();
  }
});
