import type {
  RepositoryHealthDocumentLifecycleV1,
  RepositoryHealthProjectionV1,
} from "@lervo/application-contract";
import type { HealthProjectionSources } from "./repository-health-projection.js";
import { unknownHealthMeasure } from "./repository-health-measure.js";

type Measure = RepositoryHealthProjectionV1["measures"]["freshness"];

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
    droppedSetCount: number;
    uncheckedCount: number;
  } | null;
}

const DAY = 86_400_000;
/** The view's evaluation is of an older revision than the checkout's HEAD (`pli_c55b8f9a`). */
const VIEW_BEHIND = "freshness_view_behind_head";
/** ADR-0716 section 6: findings waiting this long with no cycle mean the stage stalled. */
const STALL_MILLISECONDS = 6 * 60 * 60 * 1000;
const SOURCES = [
  ".lervo/state/knowledge/document-staleness.json",
  ".lervo/state/knowledge/freshness-cycle.json",
];

function current(at: string | null, now: Date): boolean {
  const elapsed = now.getTime() - Date.parse(at ?? "");
  return Number.isFinite(elapsed) && elapsed >= 0 && elapsed <= DAY;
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
    v.stale = v.evaluated = v.unevaluated = v.unknown = null;
    if (v.lifecycle !== undefined) v.lifecycle = null;
    v.evaluationObservedAt = v.evaluationValidUntil = null;
  }
  if (evaluation)
    v.evaluationValidUntil = new Date(Date.parse(v.evaluationObservedAt!) + DAY).toISOString();
  if (cycle) v.cycleValidUntil = new Date(Date.parse(v.cycleObservedAt!) + DAY).toISOString();
  if (!cycle) {
    v.cycleStale = v.safety = v.awaitingReview = v.refreshed = null;
    v.firstSafetyPath = v.blocked = null;
    if (v.debt !== undefined) v.debt = null;
    if (v.suspicionQueue !== undefined) v.suspicionQueue = null;
    v.cycleObservedAt = v.cycleValidUntil = null;
  }
  // A reason that names why the evaluation was refused outlives each later expiry.
  const missingEvaluation =
    measure.reason === VIEW_BEHIND ? VIEW_BEHIND : "freshness_evaluation_missing_or_stale";
  if (!evaluation && !cycle)
    return unknownHealthMeasure(
      missingEvaluation === VIEW_BEHIND ? VIEW_BEHIND : "freshness_sources_missing_or_stale",
      SOURCES,
    );
  const times = [v.evaluationObservedAt, v.cycleObservedAt].filter(
    (at): at is string => at !== null,
  );
  return {
    value: v,
    observedAt: times.sort().at(-1)!,
    validUntil: new Date(Math.max(...times.map((at) => Date.parse(at) + DAY))).toISOString(),
    source: SOURCES,
    coverage: evaluation && cycle ? "complete" : "partial",
    // ADR-0716: the staleness report is no longer what the stage acts on, so only the cycle and
    // its suspicion queue decide a gap.
    status:
      [v.cycleStale, v.safety, v.awaitingReview, v.suspicionQueue?.unchecked].some(
        (n) => (n ?? 0) > 0,
      ) ||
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
          : missingEvaluation,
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

/**
 * The queue behind the last cycle, with how long findings waited without one past six hours. Only
 * a cycle that left its fence open (`observationKey` null: a deferred call, findings past the
 * per-cycle count, a pending cross-check) wanted the next cycle; a closed fence waits for a change,
 * a hold, or a retry by design and writes nothing meanwhile, so its age is no stall.
 */
function queueHealth(
  cycle: HealthFreshnessCycleSource,
  now: Date,
): NonNullable<NonNullable<Measure["value"]>["suspicionQueue"]> | null {
  const queue = cycle.suspicionQueue;
  if (queue === undefined || queue === null) return null;
  const idle = now.getTime() - Date.parse(cycle.lastCycleAt ?? "");
  const stalled =
    cycle.summary.staleCount > 0 &&
    cycle.observationKey === null &&
    Number.isFinite(idle) &&
    idle >= STALL_MILLISECONDS;
  return {
    findings: cycle.summary.staleCount,
    unchecked: queue.uncheckedCount,
    dropped: queue.droppedSetCount,
    resident: queue.resident.status,
    stalledMilliseconds: stalled ? idle : null,
  };
}

export function projectHealthFreshness(input: HealthProjectionSources): Measure {
  const report = input.staleness;
  const evaluation =
    input.freshnessViewBehind !== true &&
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
        input.freshnessViewBehind === true ? VIEW_BEHIND : "freshness_sources_missing_or_stale",
        SOURCES,
      ),
      value: {
        stale: evaluation?.counts.stale ?? null,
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
