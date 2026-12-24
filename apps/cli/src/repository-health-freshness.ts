import { posix, sep } from "node:path";

import type {
  RepositoryHealthDocumentLifecycleV1,
  RepositoryHealthProjectionV1,
} from "@lervo/application-contract";
import type { HealthProjectionSources } from "./repository-health-projection.js";
import { unknownHealthMeasure } from "./repository-health-measure.js";

type Measure = RepositoryHealthProjectionV1["measures"]["freshness"];
type SuspicionQueue = NonNullable<NonNullable<Measure["value"]>["suspicionQueue"]>;

/** The freshness cycle state the projection reads, in the fields health uses. */
export interface HealthFreshnessCycleSource {
  lastCycleAt: string | null;
  /** The stage's fence; null when the last cycle left work for the next one. */
  observationKey?: string | null;
  summary: {
    staleCount: number;
    safetyCount: number;
    firstSafetyPath?: string | null;
    awaitingReviewCount: number;
    appliedRecentPaths: string[];
    blocked: boolean;
    debt?: Array<{ documentPath: string; reason: string; since: string }>;
  };
  /** ADR-0716: the suspicion queue's health from the last observed cycle. */
  suspicionQueue?: {
    resident: { status: string };
    /** Null when the store of suspicion sets could not be read, or was damaged once. */
    droppedSetCount: number | null;
    /** Null when the store of unchecked changes could not be read. */
    uncheckedCount: number | null;
    /** Absent from a cycle state an older version wrote. */
    lastUncheckedAt?: string | null;
    /** Absent from a cycle state an older version wrote. */
    residentUncheckedCount?: number | null;
    droppedUncheckedCount?: number | null;
    /** Null when the store did not say; absent from a cycle state an older version wrote. */
    droppedResidentUncheckedCount?: number | null;
  } | null;
}

const DAY = 86_400_000;
/** ADR-0716 section 6: findings waiting this long with no cycle mean the stage stalled. */
const STALL_MILLISECONDS = 6 * 60 * 60 * 1000;
/** The state was read in a view whose evaluation is of an older revision than the checkout's HEAD. */
const VIEW_BEHIND = "freshness_view_behind_head";
const STATE_FILES = [
  ".lervo/state/knowledge/document-staleness.json",
  ".lervo/state/knowledge/freshness-cycle.json",
];

/** The two state files, named from the checkout by the directory they were read in. */
function stateFiles(directory: string): string[] {
  return STATE_FILES.map((path) => posix.join(directory.split(sep).join(posix.sep), path));
}

function current(at: string | null, now: Date): boolean {
  const elapsed = now.getTime() - Date.parse(at ?? "");
  return Number.isFinite(elapsed) && elapsed >= 0 && elapsed <= DAY;
}

/**
 * Whether unchecked changes make a gap now. A range of the resident does at any age: no check comes
 * after the resident, so the range waits for its retry or is never checked. A gate's miss does for
 * a day: the resident checks that change later, but the miss may never be matched to that check. A
 * range of the resident the bound dropped stays a gap when every kept one is cleared, since nothing
 * shows it was checked; a gate's dropped miss does not. A cycle state that does not say whose
 * misses these are, or when the newest was, counts as a gap, and so do misses or suspicion sets
 * nobody could read.
 */
function uncheckedGap(queue: SuspicionQueue | null | undefined, now: Date): boolean {
  if (queue == null) return false;
  if (queue.resident === "unchecked" || queue.dropped === null) return true;
  if ((queue.droppedResident ?? 0) > 0 || queue.droppedResident === null) return true;
  if (queue.unchecked === 0) return false;
  if (queue.residentUnchecked !== 0) return true;
  const age = now.getTime() - Date.parse(queue.lastUncheckedAt ?? "");
  return !(age > DAY);
}

/** Each source survives loss or expiry of the other; neither supplies the other's denominator. */
export function expireHealthFreshness(measure: Measure, now: Date): Measure {
  if (measure.value === null) return measure;
  const v = { ...measure.value };
  const evaluation =
    current(v.evaluationObservedAt, now) &&
    (v.evaluationValidUntil === null || Date.parse(v.evaluationValidUntil) >= now.getTime());
  const cycle =
    current(v.cycleObservedAt, now) &&
    (v.cycleValidUntil === null || Date.parse(v.cycleValidUntil) >= now.getTime());
  if (!evaluation) {
    v.evaluated = v.unevaluated = v.unknown = null;
    if (v.verificationDue !== undefined) v.verificationDue = null;
    if (v.lifecycle !== undefined) v.lifecycle = null;
    v.evaluationObservedAt = v.evaluationValidUntil = null;
  }
  if (evaluation)
    v.evaluationValidUntil = new Date(Date.parse(v.evaluationObservedAt!) + DAY).toISOString();
  if (cycle) v.cycleValidUntil = new Date(Date.parse(v.cycleObservedAt!) + DAY).toISOString();
  if (!cycle) {
    v.stale = v.cycleStale = v.safety = v.awaitingReview = v.refreshed = null;
    v.firstSafetyPath = v.blocked = null;
    if (v.debt !== undefined) v.debt = null;
    if (v.suspicionQueue !== undefined) v.suspicionQueue = null;
    v.cycleObservedAt = v.cycleValidUntil = null;
  }
  // Why the evaluation was refused stays true at each later expiry.
  const viewBehind = measure.reason === VIEW_BEHIND;
  if (!evaluation && !cycle)
    return unknownHealthMeasure(
      viewBehind ? VIEW_BEHIND : "freshness_sources_missing_or_stale",
      measure.source,
    );
  const times = [v.evaluationObservedAt, v.cycleObservedAt].filter(
    (at): at is string => at !== null,
  );
  return {
    value: v,
    observedAt: times.sort().at(-1)!,
    validUntil: new Date(Math.max(...times.map((at) => Date.parse(at) + DAY))).toISOString(),
    source: measure.source,
    coverage: evaluation && cycle ? "complete" : "partial",
    // ADR-0716: the staleness report is no longer what the stage acts on, so only the cycle and
    // its suspicion queue decide a gap.
    status:
      [v.cycleStale, v.safety, v.awaitingReview].some((n) => (n ?? 0) > 0) ||
      uncheckedGap(v.suspicionQueue, now) ||
      v.blocked === true ||
      (v.debt?.length ?? 0) > 0 ||
      (v.suspicionQueue?.stalledMilliseconds ?? null) !== null
        ? "gap"
        : "within_target",
    reason:
      evaluation && cycle
        ? null
        : evaluation
          ? "freshness_cycle_missing_or_stale"
          : viewBehind
            ? VIEW_BEHIND
            : "freshness_evaluation_missing_or_stale",
  };
}

/** ADR-0562 shadow lifecycle counts recorded at the current HEAD; null when absent or older. */
function lifecycleCounts(
  input: HealthProjectionSources,
): RepositoryHealthDocumentLifecycleV1 | null {
  const recorded = input.lifecycle;
  if (recorded == null || recorded.revision !== input.headRevision) return null;
  const lifecycle = recorded.summary;
  return {
    current: lifecycle.states.current,
    refreshed: lifecycle.states.refreshed,
    partiallySuperseded: lifecycle.states.partially_superseded,
    superseded: lifecycle.states.superseded,
    archived: lifecycle.states.archived,
    retired: lifecycle.states.retired,
    suspect: { ...lifecycle.suspects },
    cadence: {
      perDay: lifecycle.cadence.perDay,
      periodDays: lifecycle.cadence.periodDays,
      unassessed: lifecycle.cadence.unassessed,
      remainingDays: lifecycle.cadence.remainingDays,
    },
  };
}

/** The resident's dropped ranges, null when changes were dropped and nothing says whose. */
function droppedResidentRanges(
  queue: NonNullable<HealthFreshnessCycleSource["suspicionQueue"]>,
): number | null {
  if (queue.droppedResidentUncheckedCount !== undefined) return queue.droppedResidentUncheckedCount;
  return (queue.droppedUncheckedCount ?? 0) > 0 ? null : 0;
}

/**
 * The queue behind the last cycle, with how long findings waited without one past six hours. Only
 * a cycle that left its fence open (`observationKey` null: a deferred call, findings past the
 * per-cycle count, a pending cross-check) wanted the next cycle; a closed fence waits for a change,
 * a hold, or a retry by design and writes nothing meanwhile, so its age is no stall.
 */
function queueHealth(cycle: HealthFreshnessCycleSource, now: Date): SuspicionQueue | null {
  const queue = cycle.suspicionQueue;
  if (queue === undefined || queue === null) return null;
  const idle = now.getTime() - Date.parse(cycle.lastCycleAt ?? "");
  const droppedResident = droppedResidentRanges(queue);
  const stalled =
    cycle.summary.staleCount > 0 &&
    cycle.observationKey === null &&
    Number.isFinite(idle) &&
    idle >= STALL_MILLISECONDS;
  return {
    findings: cycle.summary.staleCount,
    unchecked: queue.uncheckedCount,
    ...(queue.lastUncheckedAt === undefined ? {} : { lastUncheckedAt: queue.lastUncheckedAt }),
    ...(queue.residentUncheckedCount === undefined
      ? {}
      : { residentUnchecked: queue.residentUncheckedCount }),
    ...(droppedResident === 0 ? {} : { droppedResident }),
    dropped: queue.droppedSetCount,
    resident: queue.resident.status,
    stalledMilliseconds: stalled ? idle : null,
  };
}

export function projectHealthFreshness(input: HealthProjectionSources): Measure {
  const report = input.staleness;
  const viewBehind = input.freshnessSource?.viewBehind === true;
  const evaluation =
    !viewBehind &&
    report?.status === "observed" &&
    report.currentRevision === input.headRevision &&
    report.counts &&
    Object.values(report.counts).every((n) => Number.isSafeInteger(n) && n >= 0)
      ? report
      : null;
  const c = input.freshnessCycle;
  const cycle =
    c?.summary &&
    [c.summary.staleCount, c.summary.safetyCount, c.summary.awaitingReviewCount].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) &&
    Array.isArray(c.summary.appliedRecentPaths) &&
    typeof c.summary.blocked === "boolean"
      ? c
      : null;
  return expireHealthFreshness(
    {
      ...unknownHealthMeasure(
        viewBehind ? VIEW_BEHIND : "freshness_sources_missing_or_stale",
        stateFiles(input.freshnessSource?.directory ?? ""),
      ),
      value: {
        // ADR-0887: only the stage's findings are stale; the evaluation counts verification due.
        stale: cycle?.summary.staleCount ?? null,
        verificationDue: evaluation?.counts.stale ?? null,
        evaluated: evaluation?.counts.evaluated ?? null,
        unevaluated: evaluation?.counts.unevaluated ?? null,
        unknown: evaluation?.counts.unknown ?? null,
        lifecycle: evaluation === null ? null : lifecycleCounts(input),
        evaluationObservedAt: evaluation?.evaluatedAt ?? null,
        evaluationValidUntil: null,
        cycleObservedAt: cycle?.lastCycleAt ?? null,
        cycleValidUntil: null,
        cycleStale: cycle?.summary.staleCount ?? null,
        safety: cycle?.summary.safetyCount ?? null,
        firstSafetyPath: cycle?.summary.firstSafetyPath ?? null,
        awaitingReview: cycle?.summary.awaitingReviewCount ?? null,
        refreshed: cycle?.summary.appliedRecentPaths.length ?? null,
        blocked: cycle?.summary.blocked ?? null,
        suspicionQueue: cycle === null ? null : queueHealth(cycle, input.now),
        debt:
          cycle === null
            ? null
            : (cycle.summary.debt ?? []).map((entry) => {
                const age = input.now.getTime() - Date.parse(entry.since);
                return {
                  path: entry.documentPath,
                  reason: entry.reason,
                  since: entry.since,
                  ageMilliseconds: Number.isFinite(age) && age >= 0 ? age : null,
                };
              }),
      },
    },
    input.now,
  );
}
