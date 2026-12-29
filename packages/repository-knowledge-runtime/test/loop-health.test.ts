import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProjectStorage } from "@lervo/project-storage";
import { defaultRepositoryHoldPath, readRepositoryHold } from "@lervo/repository-registry";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { acquireFullCycleAdmission } from "../src/full-cycle-admission.js";
import { startAutonomousKnowledgeWorker } from "../src/loop.js";
import { residentActivity } from "../src/resident-activity.js";
import { startResidentWorkBesideCycles } from "../src/resident-beside-cycles.js";
import { runResidentCycle } from "../src/resident-cycle.js";
import { recordKnowledgeResidentHealth } from "../src/resident-health.js";
import { readResidentCycleState, writeResidentCycleState } from "../src/resident-cycle-state.js";

vi.mock("../src/resident-cycle.js", async (original) => ({
  ...(await original<typeof import("../src/resident-cycle.js")>()),
  runResidentCycle: vi.fn(),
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
// No kernel watch: a fixture root that does not exist would be watched from `/`, which macOS
// serves through one volume-wide FSEvents stream per process, and kernel delivery takes real time
// that fake timers cannot advance. Each test fires the captured notification itself.
const fileWatches = vi.hoisted(() => [] as { paths: readonly string[]; notify: () => void }[]);
vi.mock("../src/resident-file-watch.js", () => ({
  watchFiles: vi.fn((paths: readonly string[], notify: () => void) => {
    fileWatches.push({ paths, notify });
    return { stop: () => undefined, unwatched: [] };
  }),
}));
// The retention-only slice runs real Git and file reads, which finish in real time while fake
// timers run ahead. In a real checkout on its base branch it went on to read the fixture's missing
// `knowledgeState` and reported a TypeError, but only when Git answered before the test ended. Every
// fixture here answers `held`; loop-retention covers slices.
vi.mock("../src/retention-only-slice.js", () => ({
  runRetentionOnlySlice: vi.fn(async () => ({ kind: "held" as const })),
}));
// Nor the check of agents' memory: 30 to 90 seconds after the start it opened the fixture's store,
// which does not exist, and reported that failure whenever the disk answered before the test ended
// (pli_e14a8dd8). Its deadline and its composition stay real; loop-memory-canon covers its passes.
vi.mock("../src/agent-memory-step-failures.js", async (original) => ({
  ...(await original<typeof import("../src/agent-memory-step-failures.js")>()),
  runAgentMemoryStep: vi.fn(async () => undefined),
}));

// The work beside the cycles runs as it is, except where a test counts the loop's own timers.
vi.mock("../src/resident-beside-cycles.js", async (original) => {
  const actual = await original<typeof import("../src/resident-beside-cycles.js")>();
  return {
    ...actual,
    startResidentWorkBesideCycles: vi.fn(actual.startResidentWorkBesideCycles),
  };
});

// No real presence socket either. Every health write first waits for the presence token, which
// resolves only once a real socket listens. That wait runs in real time while fake timers run
// ahead: under host load a write was still waiting when a test checked it or called `stop()`
// (pli_7332cccc). No test here reads the token, the socket or its release, and held-presence has
// its own tests, so the token is given at once.
vi.mock("../src/held-presence.js", async (original) => ({
  ...(await original<typeof import("../src/held-presence.js")>()),
  heldRepositoryPresence: vi.fn(() => ({
    presence: {},
    token: async () => "presence-fixture",
    release: async () => undefined,
  })),
}));

/** `lervo repository hold` or `release` wrote the host hold store: every watch on it notifies. */
function holdStoreChanged() {
  const watches = fileWatches.filter((watch) => watch.paths.includes(defaultRepositoryHoldPath()));
  expect(watches.length).toBeGreaterThan(0);
  for (const watch of watches) watch.notify();
}

// The hold store and the host admission live in a private directory, never the developer's home.
let userState: string;
const savedUserState = process.env.LERVO_USER_STATE_DIRECTORY;
const admissionDirectory = () => join(userState, "knowledge-provider-admission");
beforeEach(() => {
  userState = mkdtempSync(join(tmpdir(), "lervo-loop-health-"));
  process.env.LERVO_USER_STATE_DIRECTORY = userState;
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  fileWatches.length = 0;
  if (savedUserState === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = savedUserState;
  rmSync(userState, { recursive: true, force: true });
});

it.each(["skipped", "failed", "rejected"] as const)(
  "refreshes health after a %s cycle and its heartbeat",
  async (kind) => {
    vi.useFakeTimers();
    const state = {
      schemaVersion: 1 as const,
      fingerprint: null,
      lastCycleAt: new Date().toISOString(),
      lastResult: kind === "skipped" ? ("waiting" as const) : ("failed" as const),
      idleStreak: 1,
      nextReconcileAt: null,
    };
    if (kind === "rejected")
      vi.mocked(runResidentCycle).mockRejectedValueOnce(new Error("Observation failed"));
    else
      vi.mocked(runResidentCycle).mockResolvedValueOnce({
        state,
        earliestAvailableAt: null,
        observedAt: 0,
        outcome: kind === "skipped" ? { kind } : { kind, error: new Error("Cycle failed") },
      });
    const refreshHealth = vi.fn(async () => {
      expect(recordKnowledgeResidentHealth).toHaveBeenCalled();
    });
    const onFailure = vi.fn();
    const storage = {
      paths: { repositoryRoot: "/fixture" },
      manifest: { projectId: "prj_fixture" },
    } as unknown as ProjectStorage;
    const stop = startAutonomousKnowledgeWorker({
      storage,
      workerId: "resident",
      provider: "codex",
      admissionDirectory: admissionDirectory(),
      subscribe: () => () => undefined,
      refreshHealth,
      onFailure,
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(refreshHealth).toHaveBeenCalledTimes(1);
      expect(recordKnowledgeResidentHealth).toHaveBeenCalledWith(
        expect.objectContaining({ state: kind === "skipped" ? "waiting" : "attention" }),
      );
      expect(onFailure).toHaveBeenCalledTimes(kind === "skipped" ? 0 : 1);
      expect(readResidentCycleState).toHaveBeenCalledTimes(1);
      if (kind !== "rejected") expect(writeResidentCycleState).toHaveBeenCalledTimes(1);
    } finally {
      await stop();
    }
  },
);

it("reports a failed health refresh apart from a failed cycle", async () => {
  vi.useFakeTimers();
  const cycleError = new Error("Cycle failed");
  const refreshError = new Error("Git timed out");
  vi.mocked(runResidentCycle).mockResolvedValueOnce({
    state: {
      schemaVersion: 1 as const,
      fingerprint: null,
      lastCycleAt: new Date().toISOString(),
      lastResult: "failed" as const,
      idleStreak: 0,
    },
    earliestAvailableAt: null,
    observedAt: 0,
    outcome: { kind: "failed", error: cycleError },
  });
  const onFailure = vi.fn();
  const stop = startAutonomousKnowledgeWorker({
    storage: {
      paths: { repositoryRoot: "/fixture" },
      manifest: { projectId: "prj_fixture" },
    } as unknown as ProjectStorage,
    workerId: "resident",
    provider: "codex",
    admissionDirectory: admissionDirectory(),
    subscribe: () => () => undefined,
    refreshHealth: async () => {
      throw refreshError;
    },
    onFailure,
  });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(onFailure.mock.calls).toEqual([
      [cycleError, "convergence"],
      [refreshError, "health_refresh"],
    ]);
  } finally {
    await stop();
  }
});

it("counts its cycle as running, and as waiting while another repository holds the admission", async () => {
  const activity = residentActivity();
  const holder = await acquireFullCycleAdmission({
    repositoryRoot: "/other",
    signal: new AbortController().signal,
    directory: admissionDirectory(),
  });
  const seen: unknown[] = [];
  let ended: Promise<unknown> = Promise.resolve();
  vi.mocked(runResidentCycle).mockImplementationOnce(async (cycle) => {
    seen.push(activity.read());
    ended = cycle.runFull();
    await ended;
    throw new Error("The admission was not refused.");
  });
  const stop = startAutonomousKnowledgeWorker({
    storage: {
      paths: { repositoryRoot: "/fixture" },
      manifest: { projectId: "prj_fixture" },
    } as unknown as ProjectStorage,
    workerId: "resident",
    provider: "codex",
    admissionDirectory: admissionDirectory(),
    activity,
    subscribe: () => () => undefined,
    onFailure: () => undefined,
  });
  try {
    await vi.waitFor(() =>
      expect(recordKnowledgeResidentHealth).toHaveBeenCalledWith(
        expect.objectContaining({ reason: "knowledge_cycle_admission_wait" }),
      ),
    );
    expect(seen).toEqual([{ running: 1, waiting: 0 }]);
    expect(activity.read()).toEqual({ running: 0, waiting: 1 });
  } finally {
    await stop();
    await holder.release();
  }
  await expect(ended).rejects.toMatchObject({ code: "knowledge_cancelled" });
  expect(activity.read()).toEqual({ running: 0, waiting: 0 });
});

it("refreshes health by its age bound while a long cycle runs, one refresh at a time", async () => {
  vi.useFakeTimers();
  let finishCycle: () => void = () => undefined;
  vi.mocked(runResidentCycle).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishCycle = () =>
          resolve({
            state: {
              schemaVersion: 1,
              fingerprint: null,
              lastCycleAt: new Date().toISOString(),
              lastResult: "waiting",
              idleStreak: 1,
            },
            earliestAvailableAt: null,
            observedAt: 0,
            outcome: { kind: "skipped" },
          });
      }),
  );
  let active = 0;
  let overlapped = false;
  const refreshHealth = vi.fn(async () => {
    active += 1;
    overlapped ||= active > 1;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    active -= 1;
  });
  const storage = {
    paths: { repositoryRoot: "/fixture" },
    manifest: { projectId: "prj_fixture" },
  } as unknown as ProjectStorage;
  const stop = startAutonomousKnowledgeWorker({
    storage,
    workerId: "resident",
    provider: "codex",
    admissionDirectory: admissionDirectory(),
    subscribe: () => () => undefined,
    refreshHealth,
    projectionMaximumAgeMilliseconds: 300_000,
    onFailure: vi.fn(),
  });
  try {
    await vi.advanceTimersByTimeAsync(900_000);
    // The cycle has not finished, yet the projection stayed within its 20-minute window.
    expect(refreshHealth).toHaveBeenCalledTimes(3);
    finishCycle();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(refreshHealth).toHaveBeenCalledTimes(4);
    expect(overlapped).toBe(false);
  } finally {
    // `stop()` waits for a cycle that runs, so a failed check above must not leave one unfinished.
    finishCycle();
    await stop();
  }
});

it.each(["skipped", "rejected"] as const)(
  "goes on after a %s cycle while a health refresh does not end (ADR-1110)",
  async (kind) => {
    vi.useFakeTimers();
    vi.mocked(runResidentCycle).mockImplementation(async () => {
      if (kind === "rejected") throw new Error("Observation failed");
      return {
        state: {
          schemaVersion: 1,
          fingerprint: null,
          lastCycleAt: new Date().toISOString(),
          lastResult: "waiting",
          idleStreak: 0,
        },
        earliestAvailableAt: null,
        observedAt: Date.now(),
        outcome: { kind: "skipped" },
      };
    });
    // It waits behind another repository's refresh and ends only a while after the resident's stop.
    const refreshHealth = vi.fn(
      (_movedAt: Date, ended: AbortSignal) =>
        new Promise<void>((_resolve, reject) =>
          ended.addEventListener("abort", () =>
            setTimeout(() => reject(new Error("Stopped")), 1_000),
          ),
        ),
    );
    let change!: () => void;
    const onFailure = vi.fn();
    const stop = startAutonomousKnowledgeWorker({
      storage: {
        paths: { repositoryRoot: "/fixture" },
        manifest: { projectId: "prj_fixture" },
      } as unknown as ProjectStorage,
      workerId: "resident",
      provider: "codex",
      admissionDirectory: admissionDirectory(),
      subscribe: (notify) => {
        change = notify;
        return () => undefined;
      },
      wakeDebounceMilliseconds: 1_000,
      refreshHealth,
      onFailure,
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      for (let cycles = 2; cycles <= 7; cycles += 1) {
        change();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(runResidentCycle).toHaveBeenCalledTimes(cycles);
      }
      expect(refreshHealth).toHaveBeenCalledTimes(1);
    } finally {
      const stopped = vi.fn();
      const stopping = stop().then(stopped);
      // The stop itself still waits for it, so nothing uses the store after its caller closes it.
      await vi.advanceTimersByTimeAsync(999);
      expect(stopped).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await stopping;
      vi.mocked(runResidentCycle).mockReset();
    }
    expect(onFailure).not.toHaveBeenCalledWith(expect.anything(), "health_refresh");
  },
);

it("arms a bounded number of timers while a long cycle runs past a moved head's deadline (ADR-0602)", async () => {
  // A real checkout, so the projection key is computable and only the moving head differs.
  const root = mkdtempSync(join(tmpdir(), "lervo-loop-head-"));
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  vi.useFakeTimers();
  // Nothing runs beside the cycles here. Each such work starts after a random wait and reads files in
  // real time, so its timers came to 4 to 8 in 20 runs of this test, and once to 11 in CI. Its own
  // tests cover when each is armed.
  const nothing = () => undefined;
  vi.mocked(startResidentWorkBesideCycles).mockReturnValueOnce({
    handlers: {
      retention: nothing,
      ci_runs: nothing,
      memory_canon: nothing,
      decision_comparison: nothing,
      memory_ground: nothing,
    },
    afterCycle: nothing,
    decisionStoreChanged: nothing,
    settled: async () => undefined,
  });
  const skipped = () => ({
    state: {
      schemaVersion: 1 as const,
      fingerprint: null,
      lastCycleAt: new Date().toISOString(),
      lastResult: "idle" as const,
      idleStreak: 1,
    },
    earliestAvailableAt: null,
    observedAt: Date.now(),
    outcome: { kind: "skipped" as const },
  });
  let finishCycle: () => void = () => undefined;
  // Two quick cycles: the first refreshes, the second sees a moved head inside the event interval
  // and leaves its deadline at the interval. The third runs past that deadline.
  vi.mocked(runResidentCycle)
    .mockImplementationOnce(async () => skipped())
    .mockImplementationOnce(async () => skipped())
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCycle = () => resolve(skipped());
        }),
    );
  let head = 0;
  const storage = {
    paths: { repositoryRoot: root },
    manifest: { projectId: "prj_fixture" },
    // Every read sees a new head, as a busy session appends events throughout.
    events: { latestHash: () => `evt_${(head += 1)}` },
  } as unknown as ProjectStorage;
  const refreshHealth = vi.fn(async () => undefined);
  // A deadline handed back unchanged and past would be refused and reported here.
  const onFailure = vi.fn();
  let wake!: () => void;
  const stop = startAutonomousKnowledgeWorker({
    storage,
    workerId: "resident",
    provider: "codex",
    admissionDirectory: admissionDirectory(),
    subscribe: (notify) => {
      wake = notify;
      return () => undefined;
    },
    refreshHealth,
    projectionMaximumAgeMilliseconds: 1_200_000,
    onFailure,
  });
  try {
    await vi.advanceTimersByTimeAsync(1_000);
    expect(refreshHealth).toHaveBeenCalledTimes(1);
    wake();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(runResidentCycle).toHaveBeenCalledTimes(2);
    expect(refreshHealth).toHaveBeenCalledTimes(1);
    wake();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(runResidentCycle).toHaveBeenCalledTimes(3);
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    try {
      // The moved head's event interval passes while the cycle runs: only the age bound applies. The
      // projection is armed twice: for that bound once the interval passed, and for the next bound
      // once it refreshed.
      await vi.advanceTimersByTimeAsync(1_200_000);
      expect(timeouts).toHaveBeenCalledTimes(2);
    } finally {
      timeouts.mockRestore();
    }
    expect(refreshHealth).toHaveBeenCalledTimes(2);
    expect(onFailure).not.toHaveBeenCalled();
    finishCycle();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onFailure).not.toHaveBeenCalled();
  } finally {
    // `stop()` waits for a cycle that runs, so a failed check above must not leave one unfinished.
    finishCycle();
    await stop();
    vi.mocked(runResidentCycle).mockReset();
    rmSync(root, { recursive: true, force: true });
  }
});

it("runs once more when the hold store changes during a cycle (ADR-0602)", async () => {
  vi.useFakeTimers();
  // Still held when read after the cycle, so only the change seen mid-cycle can start another.
  vi.mocked(readRepositoryHold).mockImplementation(async (repositoryRoot) => ({
    repositoryRoot,
    reason: null,
    heldAt: new Date(0).toISOString(),
  }));
  let finishCycle: () => void = () => undefined;
  const result = {
    state: {
      schemaVersion: 1 as const,
      fingerprint: null,
      lastCycleAt: new Date().toISOString(),
      lastResult: "held" as const,
      idleStreak: 1,
    },
    earliestAvailableAt: null,
    observedAt: Date.now(),
    outcome: { kind: "skipped" as const },
  };
  vi.mocked(runResidentCycle)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCycle = () => resolve(result);
        }),
    )
    .mockImplementation(async () => result);
  const storage = {
    paths: { repositoryRoot: "/fixture" },
    manifest: { projectId: "prj_fixture" },
  } as unknown as ProjectStorage;
  const stop = startAutonomousKnowledgeWorker({
    storage,
    workerId: "resident",
    provider: "codex",
    admissionDirectory: admissionDirectory(),
    subscribe: () => () => undefined,
    wakeDebounceMilliseconds: 10,
    onFailure: vi.fn(),
  });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(runResidentCycle).toHaveBeenCalledTimes(1);
    holdStoreChanged();
    finishCycle();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runResidentCycle).toHaveBeenCalledTimes(2);
    // Held again, the second cycle arms no deadline: nothing runs a third.
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(runResidentCycle).toHaveBeenCalledTimes(2);
  } finally {
    // `stop()` waits for a cycle that runs, so a failed check above must not leave one unfinished.
    finishCycle();
    await stop();
    vi.mocked(readRepositoryHold).mockImplementation(async () => null);
    vi.mocked(runResidentCycle).mockReset();
  }
});

/** A resident whose repository the owner holds until `release()`. */
function startHeldResident() {
  vi.useFakeTimers();
  let holding = true;
  vi.mocked(readRepositoryHold).mockImplementation(async (repositoryRoot) =>
    holding ? { repositoryRoot, reason: null, heldAt: new Date(0).toISOString() } : null,
  );
  vi.mocked(runResidentCycle).mockImplementation(async (input) => ({
    state: {
      schemaVersion: 1,
      fingerprint: null,
      lastCycleAt: new Date().toISOString(),
      lastResult: holding ? "held" : "idle",
      idleStreak: (input.previous?.idleStreak ?? 0) + 1,
    },
    earliestAvailableAt: null,
    observedAt: Date.now(),
    outcome: { kind: "skipped" },
  }));
  const refreshHealth = vi.fn(async () => undefined);
  const storage = {
    paths: { repositoryRoot: "/fixture" },
    manifest: { projectId: "prj_fixture" },
  } as unknown as ProjectStorage;
  const stop = startAutonomousKnowledgeWorker({
    storage,
    workerId: "resident",
    provider: "codex",
    admissionDirectory: admissionDirectory(),
    subscribe: () => () => undefined,
    refreshHealth,
    onFailure: vi.fn(),
  });
  return {
    refreshHealth,
    /** The owner releases the hold: the store changes, as `lervo repository release` writes it. */
    release: () => {
      holding = false;
      holdStoreChanged();
    },
    stop: async () => {
      await stop();
      vi.mocked(readRepositoryHold).mockImplementation(async () => null);
      vi.mocked(runResidentCycle).mockReset();
    },
  };
}

it("keeps a held repository asleep and refreshes its health once an hour (ADR-0595, ADR-0602)", async () => {
  const held = startHeldResident();
  try {
    await vi.advanceTimersByTimeAsync(600_000);
    // Held, it has no deadline at all (ADR-0602): one observation in ten minutes.
    expect(runResidentCycle).toHaveBeenCalledTimes(1);
    // One refresh shows the hold; nothing refreshes it again before the held maximum age.
    expect(held.refreshHealth).toHaveBeenCalledTimes(1);
    expect(recordKnowledgeResidentHealth).toHaveBeenLastCalledWith(
      expect.objectContaining({ state: "busy", reason: "repository_owner_hold" }),
    );
    await vi.advanceTimersByTimeAsync(2_999_000);
    expect(held.refreshHealth).toHaveBeenCalledTimes(1);
    // The held maximum age refreshes its Node, replica and attention lines after an hour.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(held.refreshHealth).toHaveBeenCalledTimes(2);
  } finally {
    await held.stop();
  }
});

it("wakes a held resident when the hold store records the release (ADR-0595, ADR-0602)", async () => {
  const held = startHeldResident();
  try {
    await vi.advanceTimersByTimeAsync(600_000);
    expect(runResidentCycle).toHaveBeenCalledTimes(1);
    const checks = vi.mocked(readRepositoryHold).mock.calls.length;
    held.release();
    // The store's watch checks the hold at once; the wake then waits out its 30-second debounce.
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.mocked(readRepositoryHold).mock.calls.length).toBeGreaterThan(checks);
    expect(runResidentCycle).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(runResidentCycle).toHaveBeenCalledTimes(2);
    expect(vi.mocked(runResidentCycle).mock.calls[1]![0].previous).toMatchObject({ idleStreak: 0 });
    expect(held.refreshHealth).toHaveBeenCalledTimes(2);
  } finally {
    await held.stop();
  }
});

it("backs off a cycle that keeps failing outside the fence and resets on a wakeup (ADR-0595)", async () => {
  vi.useFakeTimers();
  vi.mocked(runResidentCycle).mockRejectedValue(new Error("Observation failed"));
  let wake!: () => void;
  const storage = {
    paths: { repositoryRoot: "/fixture" },
    manifest: { projectId: "prj_fixture" },
  } as unknown as ProjectStorage;
  const stop = startAutonomousKnowledgeWorker({
    storage,
    workerId: "resident",
    provider: "codex",
    admissionDirectory: admissionDirectory(),
    subscribe: (notify) => {
      wake = notify;
      return () => undefined;
    },
    onFailure: vi.fn(),
  });
  try {
    // Failures at 0, 1, 3 and 7 minutes: 60, 120 and 240 seconds apart, never every minute.
    await vi.advanceTimersByTimeAsync(420_000);
    expect(runResidentCycle).toHaveBeenCalledTimes(4);
    // The fourth failure waits 8 minutes, until 15 minutes.
    await vi.advanceTimersByTimeAsync(400_000);
    expect(runResidentCycle).toHaveBeenCalledTimes(4);
    wake();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(runResidentCycle).toHaveBeenCalledTimes(5);
    // The wakeup reset the streak, so the next failure retries after the base minute.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runResidentCycle).toHaveBeenCalledTimes(6);
  } finally {
    await stop();
    vi.mocked(runResidentCycle).mockReset();
  }
});
