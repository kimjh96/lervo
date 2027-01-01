import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProjectStorage } from "@lervo/project-storage";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ConvergenceContinuity } from "../src/convergence-continuity.js";
import type { ConvergenceOwnership } from "../src/convergence-owner.js";
import type { ConvergenceOwnerVerdict } from "../src/convergence-owner-verdict.js";
import { startAutonomousKnowledgeWorker } from "../src/loop.js";
import { startResidentWorkBesideCycles } from "../src/resident-beside-cycles.js";
import { runResidentCycle } from "../src/resident-cycle.js";
import { writeHostConfig } from "./convergence-owner-hosts.js";

vi.mock("../src/resident-cycle.js", async (original) => ({
  ...(await original<typeof import("../src/resident-cycle.js")>()),
  runResidentCycle: vi.fn(),
}));
// The work beside cycles (ADR-0660, 0962, 0973) arms deadlines of its own, which its own tests
// cover; without it, every timer left here is one the loop armed.
vi.mock("../src/resident-beside-cycles.js", async (original) => ({
  ...(await original<typeof import("../src/resident-beside-cycles.js")>()),
  startResidentWorkBesideCycles: vi.fn(),
}));
vi.mock("@lervo/repository-registry", async (original) => ({
  ...(await original<typeof import("@lervo/repository-registry")>()),
  readRepositoryHold: vi.fn(async () => null),
}));
vi.mock("../src/resident-health.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/resident-health.js")>()),
  recordKnowledgeResidentHealth: vi.fn(async () => ({ earlierWriters: false })),
}));
vi.mock("../src/resident-cycle-state.js", () => ({
  readResidentCycleState: vi.fn(async () => null),
  writeResidentCycleState: vi.fn(async () => undefined),
}));

let root: string;
const afterCycle = vi.fn();
const savedUserState = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lervo-owner-deadline-"));
  process.env.LERVO_USER_STATE_DIRECTORY = join(root, "user-state");
  vi.mocked(startResidentWorkBesideCycles).mockReturnValue({
    handlers: {
      retention: vi.fn(),
      ci_runs: vi.fn(),
      memory_canon: vi.fn(),
      decision_comparison: vi.fn(),
      memory_ground: vi.fn(),
    },
    afterCycle,
    decisionStoreChanged: vi.fn(),
    settled: async () => undefined,
  });
  vi.mocked(runResidentCycle).mockImplementation(async () => ({
    state: {
      schemaVersion: 1,
      fingerprint: null,
      lastCycleAt: new Date().toISOString(),
      lastResult: "idle",
      idleStreak: 1,
      nextReconcileAt: null,
    },
    earliestAvailableAt: null,
    observedAt: Date.now(),
    outcome: { kind: "skipped" },
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  if (savedUserState === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = savedUserState;
  rmSync(root, { recursive: true, force: true });
});

function verdict(
  role: ConvergenceOwnerVerdict["role"],
  mode: ConvergenceOwnerVerdict["mode"],
): ConvergenceOwnerVerdict {
  const now = Date.now();
  return {
    role,
    reason: role === "owner" ? "lease_granted" : "lease_held_elsewhere",
    mode,
    hostHash: `sha256:${"a".repeat(64)}`,
    hostLabel: "mac",
    holder: null,
    validUntil:
      role === "owner" && mode === "hub" ? new Date(now + 25 * 60_000).toISOString() : null,
    wakeAt: null,
    grantedAt: null,
    yieldUntil: null,
    observedAt: new Date(now).toISOString(),
  } as ConvergenceOwnerVerdict;
}

function storage(): ProjectStorage {
  return {
    paths: { repositoryRoot: root },
    manifest: {
      schemaVersion: 1,
      projectId: "prj_owner_deadline",
      name: "owner-deadline",
      root: ".",
      createdAt: "2026-11-21T00:00:00.000Z",
      dataPolicy: {},
    },
  } as unknown as ProjectStorage;
}

/** Real turns only, so held sockets and file events settle while fake timers stay put. */
async function turns(count: number): Promise<void> {
  for (let turn = 0; turn < count; turn++) await new Promise((settle) => setImmediate(settle));
}

it("arms no timer once a standalone owner is idle (ADR-0602)", { timeout: 60_000 }, async () => {
  const mode = "standalone" as const;
  await writeHostConfig(root, { hostId: `hst_${"1".repeat(32)}`, label: "mac", mode });
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  const observe = vi.fn(async () => verdict("owner", mode));
  const stop = startAutonomousKnowledgeWorker({
    storage: storage(),
    workerId: "resident",
    provider: "codex",
    subscribe: () => () => undefined,
    ownership: { observe } as unknown as ConvergenceOwnership,
    onFailure: vi.fn(),
  });
  try {
    // Due timers fire (the first cycle is one), but the clock does not move. The start reads files
    // for real, so the wait for the cycle's end is in real time: a number of turns runs out on a
    // slow runner.
    const startedBy = performance.now() + 20_000;
    while (afterCycle.mock.calls.length === 0 && performance.now() < startedBy) {
      await vi.advanceTimersByTimeAsync(0);
      await turns(1);
    }
    await turns(50);
    expect(afterCycle).toHaveBeenCalledTimes(1);
    expect(runResidentCycle).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledTimes(1);
    // Each opened watch asks for looks at the gap it made (ADR-1166): at 2 seconds the last, and
    // one more after it for the watches opened meanwhile. None opens a watch, so they end there.
    await vi.advanceTimersByTimeAsync(4_000);
    await turns(50);
    // No owner renewal, no reconcile, no poll: an idle owner waits on changes alone.
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    await turns(20);
    expect(vi.getTimerCount()).toBe(0);
    expect(runResidentCycle).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledTimes(1);
  } finally {
    await stop();
  }
});

it("turns continuity at once when this host takes over, with no poll while waiting (ADR-0478, ADR-0602)", async () => {
  await writeHostConfig(root, {
    hostId: `hst_${"1".repeat(32)}`,
    label: "mac",
    mode: "standalone",
  });
  const roles: ConvergenceOwnerVerdict["role"][] = ["waiting_owner", "owner"];
  const observe = vi.fn(async () => verdict(roles.shift() ?? "owner", "hub"));
  const turn = vi.fn(async (_input: { force?: boolean }) => ({
    status: "current" as const,
    state: null,
  }));
  let wake: () => void = () => undefined;
  const stop = startAutonomousKnowledgeWorker({
    storage: storage(),
    workerId: "resident",
    provider: "codex",
    subscribe: (notify) => {
      wake = notify;
      return () => undefined;
    },
    wakeDebounceMilliseconds: 1,
    ownership: { observe } as unknown as ConvergenceOwnership,
    continuity: { turn, inputPaths: () => [] } as unknown as ConvergenceContinuity,
    onFailure: vi.fn(),
  });
  try {
    await vi.waitFor(() => expect(runResidentCycle).toHaveBeenCalledTimes(1));
    expect(turn.mock.calls.every(([input]) => input.force !== true)).toBe(true);
    // The holder's release reaches this host as a change; its observation is the takeover.
    wake();
    await vi.waitFor(() => expect(observe).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(turn).toHaveBeenLastCalledWith(expect.objectContaining({ force: true })),
    );
  } finally {
    await stop();
  }
});
