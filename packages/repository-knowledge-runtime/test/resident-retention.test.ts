import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { CAS_RETENTION_HOST_PAUSE_MILLISECONDS as PAUSE } from "../src/cas-retention-host-turns.js";
import type { CasRetentionSlice } from "../src/cas-retention-slice.js";
import { recordRetentionWait } from "../src/cas-retention-wait.js";
import { ResidentDeadlineTimer } from "../src/resident-deadline-timer.js";
import {
  RETENTION_BACKOFF_CEILING_MILLISECONDS as CEILING,
  nextRetentionWake,
  residentRetention,
  retentionPendingAfterCycle,
  retentionFailureBackoff,
  retentionStartDelay,
} from "../src/resident-retention.js";
import type { RetentionOnlyOutcome } from "../src/retention-only-slice.js";

// ADR-0660: when the resident asks for its next retention-only slice.
const NOW = Date.parse("2026-11-28T12:00:00.000Z");
const START = 45_000;
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

function ran(remaining: boolean): RetentionOnlyOutcome {
  return {
    kind: "slice",
    slice: {
      outcome: "ran",
      observation: { remaining } as CasRetentionSlice["observation"],
      retryAt: null,
    },
  };
}

it("keeps the next slice due while a pass leaves work, and comes back for a deferred turn", () => {
  expect(nextRetentionWake(ran(true), PAUSE, NOW)).toEqual({
    at: NOW + PAUSE,
    backoff: PAUSE,
    wait: null,
  });
  // A deferred turn holds its place only if its owner comes back exactly when told.
  expect(
    nextRetentionWake({ kind: "turn_deferred", retryAt: NOW + 12_000 }, 4 * PAUSE, NOW),
  ).toEqual({ at: NOW + 12_000, backoff: 4 * PAUSE, wait: "retention_turn" });
});

it("lets the resident idle once no work is left, and on a held or off-base checkout", () => {
  expect(nextRetentionWake(ran(false), 4 * PAUSE, NOW)).toEqual({
    at: null,
    backoff: PAUSE,
    wait: null,
  });
  expect(nextRetentionWake({ kind: "held" }, PAUSE, NOW).at).toBeNull();
  expect(nextRetentionWake({ kind: "off_base" }, PAUSE, NOW).at).toBeNull();
});

it("backs off to ten minutes behind live work or busy cycles, and resumes after a slice", () => {
  const entryYield: RetentionOnlyOutcome = {
    kind: "slice",
    slice: { outcome: "entry_yield", observation: null, retryAt: null },
  };
  let backoff = PAUSE;
  const waits: number[] = [];
  const busy = { kind: "admission_busy" as const };
  for (const outcome of [entryYield, { kind: "live_work" as const }, busy, entryYield]) {
    const next = nextRetentionWake(outcome, backoff, NOW);
    waits.push(next.at! - NOW);
    backoff = next.backoff;
  }
  expect(waits).toEqual([2 * PAUSE, 4 * PAUSE, 8 * PAUSE, 16 * PAUSE]);
  for (let index = 0; index < 4; index++)
    backoff = nextRetentionWake({ kind: "live_work" }, backoff, NOW).backoff;
  expect(backoff).toBe(CEILING);
  expect(nextRetentionWake(busy, backoff, NOW)).toMatchObject({
    at: NOW + CEILING,
    wait: "admission_busy",
  });
  expect(nextRetentionWake(ran(true), backoff, NOW)).toMatchObject({
    at: NOW + PAUSE,
    backoff: PAUSE,
  });
});

it("arms after a full cycle for a pass that left work, or an observation that says nothing current", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-resident-retention-"));
  directories.push(root);
  const state = resolve(root, ".lervo/state/knowledge");
  await mkdir(state, { recursive: true });
  const record = (observation: Record<string, unknown>) =>
    writeFile(resolve(state, "cas-retention-observation.json"), JSON.stringify(observation));
  const pending = () => retentionPendingAfterCycle(root, NOW, START);
  // Missing: the slice decides whether a pass is due, after the start delay.
  expect(pending()).toBe(NOW + START);
  const observedAt = new Date(NOW - 60_000).toISOString();
  await record({ status: "collected", observedAt, remaining: true });
  expect(pending()).toBe(NOW + PAUSE);
  await record({ status: "collected", observedAt, remaining: false });
  expect(pending()).toBeNull();
  await record({ status: "unavailable", observedAt, remaining: false });
  expect(pending()).toBeNull();
  // Written before ADR-0660, as on WSL after the upgrade: no `remaining`.
  await record({ status: "yielded", observedAt, removedObjects: 0 });
  expect(pending()).toBe(NOW + START);
  // Older than the rescan interval.
  const stale = new Date(NOW - 25 * 60 * 60_000).toISOString();
  await record({ status: "collected", observedAt: stale, remaining: false });
  expect(pending()).toBe(NOW + START);
  // A full cycle whose retention was denied the turn comes back exactly when the denial said,
  // even though its last pass left nothing.
  await record({ status: "collected", observedAt, remaining: false });
  await recordRetentionWait(state, "retention_turn", NOW - 5_000, { retryAt: NOW + 12_000 });
  expect(pending()).toBe(NOW + 12_000);
  // A denial whose moment passed long ago no longer speaks.
  await recordRetentionWait(state, "retention_turn", NOW - 60_000, { retryAt: NOW - 30_000 });
  expect(pending()).toBeNull();
});

it("spreads a resident's first slice over 30 to 90 seconds", () => {
  expect(retentionStartDelay(() => 0)).toBe(30_000);
  expect(retentionStartDelay(() => 0.5)).toBe(60_000);
  expect(retentionStartDelay(() => 0.999_999)).toBeLessThan(90_000);
});

it("comes back when a pass that is not due yet falls due", () => {
  // The rescan, or the idle answer's recheck: no change would wake a quiet repository for it.
  expect(
    nextRetentionWake({ kind: "not_due", dueAt: NOW + 6 * 60 * 60_000 }, 4 * PAUSE, NOW),
  ).toEqual({
    at: NOW + 6 * 60 * 60_000,
    backoff: PAUSE,
    wait: null,
  });
});

function controller(overrides: Partial<Parameters<typeof residentRetention>[0]> = {}) {
  const armed: (number | null)[] = [];
  const waits: unknown[] = [];
  const failures: unknown[] = [];
  const details: unknown[] = [];
  const retention = residentRetention({
    runSlice: async () => ran(true),
    pendingAfterCycle: async () => NOW + PAUSE,
    liveWorkPending: async () => false,
    cycleRunning: () => false,
    arm: (at) => armed.push(at),
    recordWait: async (cause, _now, detail) => {
      waits.push(cause);
      details.push(detail);
    },
    stopped: () => false,
    onFailure: (error) => failures.push(error),
    now: () => NOW,
    ...overrides,
  });
  return { retention, armed, waits, details, failures };
}

it("records a failing attempt with its code and retries it, waiting up to an hour", async () => {
  let fail = true;
  const { retention, armed, waits, details, failures } = controller({
    runSlice: async () => {
      if (fail) throw Object.assign(new Error("database is locked"), { errcode: 5 });
      return ran(false);
    },
  });
  for (let attempt = 0; attempt < 8; attempt++) await retention.run();
  expect(failures).toHaveLength(8);
  expect(armed.map((at) => at! - NOW)).toEqual([
    2 * PAUSE,
    4 * PAUSE,
    8 * PAUSE,
    16 * PAUSE,
    32 * PAUSE,
    64 * PAUSE,
    60 * 60_000,
    60 * 60_000,
  ]);
  expect(retentionFailureBackoff(64)).toBe(60 * 60_000);
  expect(waits.every((cause) => cause === "failed")).toBe(true);
  expect(details.at(-1)).toEqual({ code: "sqlite_busy", failures: 8 });
  // A slice that runs ends the streak and clears the record.
  fail = false;
  await retention.run();
  expect(waits.at(-1)).toBeNull();
  expect(armed.at(-1)).toBeNull();
});

it("runs no slice and arms nothing while a full cycle runs", async () => {
  let cycleRunning = true;
  let slices = 0;
  const { retention, armed } = controller({
    runSlice: async () => {
      slices++;
      return ran(true);
    },
    cycleRunning: () => cycleRunning,
  });
  await retention.run();
  expect(slices).toBe(0);
  cycleRunning = false;
  await retention.afterCycle();
  await retention.run();
  expect(slices).toBe(1);
  expect(armed).toEqual([NOW + PAUSE, NOW + PAUSE]);
});

it("keeps its live-work backoff after a full cycle, and records why it waits", async () => {
  let live = true;
  const { retention, armed, waits } = controller({
    runSlice: async () => ({ kind: "live_work" }),
    liveWorkPending: async () => live,
  });
  await retention.run();
  await retention.run();
  expect(armed).toEqual([NOW + 2 * PAUSE, NOW + 4 * PAUSE]);
  expect(waits).toEqual(["live_work", "live_work"]);
  await retention.afterCycle();
  expect(armed.at(-1)).toBe(NOW + 4 * PAUSE);
  live = false;
  await retention.afterCycle();
  expect(armed.at(-1)).toBe(NOW + PAUSE);
});

it("reports no failure for a slice cut short by the resident stopping", async () => {
  const { retention, armed, failures } = controller({
    runSlice: async () => {
      throw Object.assign(new Error("cancelled"), { code: "knowledge_cancelled" });
    },
    stopped: () => true,
  });
  await retention.run();
  expect(failures).toEqual([]);
  expect(armed).toEqual([]);
});

it("arms its first slice at start, and a full cycle with nothing to say never disarms it", async () => {
  const { retention, armed } = controller({
    pendingAfterCycle: async () => null,
    startDelay: () => START,
  });
  retention.start();
  await retention.afterCycle();
  expect(armed).toEqual([NOW + START]);
});

function gate<T>() {
  let open!: (value: T) => void;
  const promise = new Promise<T>((resolveGate) => (open = resolveGate));
  return { promise, open };
}

// A full cycle's answer is worked out before the slice it would arm; a slice that runs or started
// meanwhile arms from what it found. Armed anyway, the stale answer named the moment that started
// the slice, and the resident's timer refused it as a spin (resident-retention-start.test.ts, CI
// run 48078617058), or it fired during the slice and the slice's own arm was refused.
it.each([
  { when: "comes back while the slice it would arm runs", cycleAnswer: 30_000, order: "live" },
  { when: "comes back after that slice ends", cycleAnswer: 30_000, order: "pass" },
  { when: "fires during a slice that was running", cycleAnswer: 90_000, order: "record" },
] as const)(
  "arms each slice once, from the slice, when a full cycle's answer $when",
  async ({ cycleAnswer, order }) => {
    vi.useFakeTimers({ now: NOW });
    try {
      const refused: number[] = [];
      const live = gate<boolean>();
      const pass = gate<RetentionOnlyOutcome>();
      const recorded = gate<void>();
      const timer = new ResidentDeadlineTimer<"retention">(
        () => void retention.run(),
        Date.now,
        (_name, at) => refused.push(at),
      );
      const { retention, failures } = controller({
        runSlice: () => pass.promise,
        pendingAfterCycle: async (now) => now + cycleAnswer,
        liveWorkPending: () => live.promise,
        arm: (at) => timer.set("retention", at),
        recordWait: () => (order === "record" ? recorded.promise : Promise.resolve()),
        now: Date.now,
        startDelay: () => START,
      });
      retention.start();
      if (order !== "record") {
        // The cycle's answer is still out when the start deadline fires and a slice begins.
        const afterCycle = retention.afterCycle();
        await vi.advanceTimersByTimeAsync(START);
        const answer = async () => {
          live.open(false);
          await afterCycle;
        };
        const sliceEnds = async () => {
          pass.open(ran(true));
          await retention.settled();
        };
        for (const step of order === "live" ? [answer, sliceEnds] : [sliceEnds, answer])
          await step();
      } else {
        // The slice began first; its record outlasts the cycle's answer, which falls due.
        await vi.advanceTimersByTimeAsync(START);
        live.open(false);
        await retention.afterCycle();
        pass.open(ran(true));
        await vi.advanceTimersByTimeAsync(cycleAnswer);
        recorded.open();
        await retention.settled();
      }
      expect(refused).toEqual([]);
      expect(failures).toEqual([]);
      expect(timer.get("retention")).toBe(NOW + START + PAUSE);
      timer.stop();
    } finally {
      vi.useRealTimers();
    }
  },
);
