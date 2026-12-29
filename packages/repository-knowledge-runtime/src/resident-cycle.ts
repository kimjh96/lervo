import type { ConvergenceSourceFingerprint } from "./source-fingerprint.js";
import type { ResidentCycleResult, ResidentCycleState } from "./resident-cycle-state.js";
import type { runAutonomousKnowledgeWorker } from "./worker.js";
import { residentCycleFailure } from "./resident-cycle-failure.js";

export const RESIDENT_RECONCILE_BASE_MILLISECONDS = 60_000;
export const RESIDENT_RECONCILE_CEILING_MILLISECONDS = 900_000;
const SKIPPABLE = new Set<ResidentCycleResult>(["idle", "waiting", "attention", "held"]);
const MINIMUM_DUE_DELAY_MILLISECONDS = 1_000;

type WorkerResult = Awaited<ReturnType<typeof runAutonomousKnowledgeWorker>>;

export type ResidentCycleOutcome =
  | { kind: "skipped" }
  | { kind: "completed"; result: WorkerResult }
  | { kind: "failed"; error: unknown };

/**
 * ADR-0580: when a convergence retry's next attempt lies in the future, the retry is parked, not
 * work. Returns that attempt time, or null when the result holds no parked retry.
 */
function parkedRetryAt(result: WorkerResult, now: number): number | null {
  // A cycle that gave way after convergence knows it too.
  if (result.convergence?.state !== "retry_scheduled") return null;
  const due = Date.parse(result.convergence.retry?.nextAttemptAt ?? "");
  return Number.isFinite(due) && due > now ? due : null;
}

/**
 * The earliest future moment among the fence's observation and a parked retry. The fence was
 * observed before the cycle, so a retry the cycle itself rescheduled is known only from the result.
 */
function nextDueAt(observed: number | null, retryAt: number | null, now: number): number | null {
  const future = [observed, retryAt].filter((at): at is number => at !== null && at > now);
  return future.length === 0 ? observed : Math.min(...future);
}

function readLocalWake(observe: (() => number | null) | undefined): number | null {
  try {
    return observe?.() ?? null;
  } catch {
    // An unreadable input is the fence's to report; the due time read before the cycle stands.
    return null;
  }
}

/**
 * ADR-0727: folds the local due moment read after the cycle into the next due time. A future one
 * is scheduled. One that fell due while the cycle ran gets a cycle at once, because the cycle may
 * have read the work before it was due. One already due before the cycle began is work the cycle
 * saw and left, so it waits for a change, as a due delivery does, and never spins.
 */
function withLocalWakeAfter(
  due: number | null,
  after: number | null,
  startedAt: number,
  finishedAt: number,
): number | null {
  if (after === null || after <= startedAt) return due;
  const at = after > finishedAt ? after : finishedAt + MINIMUM_DUE_DELAY_MILLISECONDS;
  return due === null || due <= finishedAt ? at : Math.min(due, at);
}

/**
 * Whether a cycle ended with its own work undone, though nothing it waits for has to change this
 * repository. ADR-1048: a `busy` one gave way to an upgrade, another repository, or a live lock; a
 * held repository did nothing and wakes when its hold changes (ADR-0595). ADR-1061: one that only
 * prepared never came to the steps after the preparation.
 */
function leftWorkUndone(result: WorkerResult): boolean {
  if (result.status === "busy") return result.reason !== "repository_owner_hold";
  return result.status === "processed" && result.onlyPrepared === true;
}

export function classifyResidentCycle(result: WorkerResult, now: number): ResidentCycleResult {
  if (result.status === "waiting_owner")
    return ["waiting_owner", "ineligible", "yielding"].includes(result.owner.role)
      ? "waiting"
      : "attention";
  // ADR-0595: a held repository did nothing, so it backs off like an idle one instead of
  // spinning at the base cadence; the hold is in the fingerprint, so a release wakes it.
  // Undone work counts as work whatever convergence state the result carries: that state is an
  // earlier cycle's, and an idle class would let the next cycle be skipped.
  if (leftWorkUndone(result)) return "processed";
  if (result.status === "busy") return "held";
  if (result.outcomes.length > 0) return "processed";
  if (
    result.freshness?.status === "completed" &&
    (result.freshness.candidateCount > 0 || result.freshness.verifiedCount > 0)
  )
    return "processed";
  if (
    result.ownerTurns?.instructionCapture.status === "completed" &&
    result.ownerTurns.instructionCapture.assessedCount > 0
  )
    return "processed";
  // ADR-0580: the fence wakes the resident when the parked attempt falls due, and a due delivery
  // is never skipped, so backing off here cannot delay the attempt.
  if (parkedRetryAt(result, now) !== null) return "idle";
  switch (result.convergence.state) {
    case "idle":
      return "idle";
    case "waiting_authority":
      return "waiting";
    case "attention_required":
    case "recovery_required":
      return "attention";
    default:
      return "processed";
  }
}

/**
 * A cycle may be skipped only after an idle-class full cycle observed the same fingerprint and no
 * delivery is due. ADR-0602: there is no age bound. Every input a full cycle acts on is in the
 * fingerprint: local state by content or metadata, time-based stages by what is due, and Hub
 * coordination state by the Hub's `knowledge` change token.
 */
export function residentCycleSkippable(input: {
  previous: ResidentCycleState | null;
  observed: ConvergenceSourceFingerprint | null;
  now: number;
}): boolean {
  const { previous, observed, now } = input;
  if (previous === null || observed === null || previous.fingerprint === null) return false;
  if (!SKIPPABLE.has(previous.lastResult) || previous.fingerprint !== observed.fingerprint)
    return false;
  if (observed.earliestAvailableAt !== null && observed.earliestAvailableAt <= now) return false;
  return previous.lastCycleAt !== null;
}

/**
 * `min(ceiling, base × 2^(idleStreak − 1), earliestAvailableAt − now)`, never a busy loop. The
 * streak counts consecutive idle-class cycles including the latest, so idle delays run 1, 2, 4, 8
 * and then 15 minutes, and a working cycle returns to the base.
 *
 * `observedAt` is when `earliestAvailableAt` was read. A delivery that was still in the future
 * then but fell due before the delay is computed wakes the resident at once (ADR-0580); one that
 * was already due when observed keeps the backoff, so deferred work never busy-loops.
 */
export function residentReconcileDelay(input: {
  idleStreak: number;
  now: number;
  earliestAvailableAt: number | null;
  observedAt?: number;
  baseMilliseconds: number;
  ceilingMilliseconds: number;
}): number {
  if (
    input.earliestAvailableAt !== null &&
    input.observedAt !== undefined &&
    input.earliestAvailableAt > input.observedAt &&
    input.earliestAvailableAt <= input.now
  )
    return MINIMUM_DUE_DELAY_MILLISECONDS;
  let delay = Math.min(
    input.ceilingMilliseconds,
    input.baseMilliseconds * 2 ** Math.min(Math.max(0, input.idleStreak - 1), 30),
  );
  if (input.earliestAvailableAt !== null && input.earliestAvailableAt > input.now)
    delay = Math.min(
      delay,
      Math.max(MINIMUM_DUE_DELAY_MILLISECONDS, input.earliestAvailableAt - input.now),
    );
  return delay;
}

/**
 * ADR-0602: when a resident with no change signal looks again: the moment a delivery or local
 * time-based stage falls due, or never. There is no idle backoff and no forced cycle. A due time
 * that passed while the cycle ran wakes it after a second. One that was already due when observed
 * is deferred work the cycle could not take, so it waits for a change or the next due time
 * instead of looping.
 */
export function residentReconcileAt(input: {
  now: number;
  earliestAvailableAt: number | null;
  observedAt: number;
}): number {
  const due = input.earliestAvailableAt;
  if (due !== null && due > input.observedAt && due <= input.now)
    return input.now + MINIMUM_DUE_DELAY_MILLISECONDS;
  if (due !== null && due > input.now)
    return Math.max(due, input.now + MINIMUM_DUE_DELAY_MILLISECONDS);
  return Number.POSITIVE_INFINITY;
}

/**
 * ADR-0602: the resident's next cycle after one that just ended: the reconcile deadline (a due
 * time), or a retry, whichever is first; Infinity when only a change can give it work. A failed
 * cycle and an ownership the Hub could not confirm retry with a growing delay. A cycle that left its
 * work undone retries after the base delay, because it resets the idle streak.
 */
export function residentNextCycleAt(input: {
  now: number;
  cycle: {
    outcome: ResidentCycleOutcome;
    state: Pick<ResidentCycleState, "lastCycleAt" | "lastResult" | "idleStreak">;
    earliestAvailableAt: number | null;
    observedAt: number;
  };
  unverifiable: boolean;
  baseMilliseconds: number;
  ceilingMilliseconds: number;
}): number {
  const { now, cycle } = input;
  const reconcileAt = residentReconcileAt({
    now,
    earliestAvailableAt: cycle.earliestAvailableAt,
    // The cycle's own ending runs in between, so a due time can pass meanwhile.
    observedAt: cycle.observedAt,
  });
  const undone = cycle.outcome.kind === "completed" && leftWorkUndone(cycle.outcome.result);
  const retryAt =
    cycle.state.lastResult === "failed" || input.unverifiable || undone
      ? now +
        residentReconcileDelay({
          idleStreak: cycle.state.idleStreak,
          now,
          earliestAvailableAt: null,
          baseMilliseconds: input.baseMilliseconds,
          ceilingMilliseconds: input.ceilingMilliseconds,
        })
      : Number.POSITIVE_INFINITY;
  return Math.min(reconcileAt, retryAt);
}

/** The validated retry cadence: the base and ceiling bound the failure backoff. */
export function residentCadence(input: {
  intervalMilliseconds?: number;
  reconcileCeilingMilliseconds?: number;
}): { base: number; ceiling: number } {
  const base = input.intervalMilliseconds ?? RESIDENT_RECONCILE_BASE_MILLISECONDS;
  if (!Number.isSafeInteger(base) || base < 100 || base > RESIDENT_RECONCILE_BASE_MILLISECONDS)
    throw new Error("Invalid convergence interval.");
  const ceiling = input.reconcileCeilingMilliseconds ?? RESIDENT_RECONCILE_CEILING_MILLISECONDS;
  if (
    !Number.isSafeInteger(ceiling) ||
    ceiling < base ||
    ceiling > RESIDENT_RECONCILE_CEILING_MILLISECONDS
  )
    throw new Error("Invalid convergence reconciliation ceiling.");
  return { base, ceiling };
}

/**
 * Idle, held, skipped and failed cycles back off (ADR-0595 adds held); work, a busy cycle that is
 * not a hold, and wakeups reset the streak.
 */
export function nextIdleStreak(streak: number, outcome: ResidentCycleResult | "skipped"): number {
  return outcome === "processed" ? 0 : Math.min(streak + 1, 64);
}

/** Observe once, then either skip on an unchanged fence or run one full cycle. */
export async function runResidentCycle(input: {
  repositoryRoot: string;
  previous: ResidentCycleState | null;
  now: () => number;
  observe: () => Promise<ConvergenceSourceFingerprint>;
  runFull: () => Promise<WorkerResult>;
  /**
   * ADR-0727: the local time-based due moment, read again once the full cycle ends. A cycle can
   * write one itself (a record's quiet time, a turn queued meanwhile), and the fence read before the
   * cycle cannot know it.
   */
  observeLocalWake?: () => number | null;
}): Promise<{
  outcome: ResidentCycleOutcome;
  state: Omit<ResidentCycleState, "nextReconcileAt">;
  earliestAvailableAt: number | null;
  /** When `earliestAvailableAt` was last known to be accurate. */
  observedAt: number;
}> {
  const startedAt = input.now();
  let observed: ConvergenceSourceFingerprint | null;
  try {
    observed = await input.observe();
  } catch {
    // Any unreadable fence input forfeits the skip; the full cycle reports the real failure.
    observed = null;
  }
  const previousStreak = input.previous?.idleStreak ?? 0;
  if (
    residentCycleSkippable({
      previous: input.previous,
      observed,
      now: startedAt,
    })
  )
    return {
      outcome: { kind: "skipped" },
      state: { ...input.previous!, idleStreak: nextIdleStreak(previousStreak, "skipped") },
      earliestAvailableAt: observed!.earliestAvailableAt,
      observedAt: startedAt,
    };
  const lastCycleAt = new Date(startedAt).toISOString();
  try {
    const result = await input.runFull();
    const finishedAt = input.now();
    const lastResult = classifyResidentCycle(result, finishedAt);
    return {
      outcome: { kind: "completed", result },
      state: {
        schemaVersion: 1,
        fingerprint: observed?.fingerprint ?? null,
        lastCycleAt,
        lastResult,
        lastFailure: null,
        idleStreak: nextIdleStreak(previousStreak, lastResult),
      },
      earliestAvailableAt: withLocalWakeAfter(
        nextDueAt(
          observed?.earliestAvailableAt ?? null,
          parkedRetryAt(result, finishedAt),
          finishedAt,
        ),
        readLocalWake(input.observeLocalWake),
        startedAt,
        finishedAt,
      ),
      observedAt: finishedAt,
    };
  } catch (error) {
    return {
      outcome: { kind: "failed", error },
      state: {
        schemaVersion: 1,
        fingerprint: null,
        lastCycleAt,
        lastResult: "failed",
        lastFailure: {
          ...residentCycleFailure(error, input.repositoryRoot),
          at: new Date(input.now()).toISOString(),
        },
        idleStreak: nextIdleStreak(previousStreak, "failed"),
      },
      earliestAvailableAt: null,
      observedAt: input.now(),
    };
  }
}
