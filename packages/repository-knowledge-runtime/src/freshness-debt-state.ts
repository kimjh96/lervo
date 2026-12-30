import {
  projectDocumentFreshnessDebt,
  type DocumentFreshnessAdmission,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessDebt,
  type DocumentFreshnessPolicy,
} from "@lervo/repository-knowledge";

import { freshnessCrossCheckDay, freshnessCrossChecksDue } from "./freshness-cross-check-budget.js";
import type { FreshnessCycleState } from "./freshness-state-store.js";

const HOUR = 3_600_000;
const MAXIMUM_ZERO_SUCCESS_BACKOFF = 24 * HOUR;
const ZERO_SUCCESS_ATTEMPTS = 5;

/**
 * ADR-0561 holds of the freshness stage: Lervo debt per finding and the zero-success generation
 * hold. Both are Lervo's own backoff, recorded in the rebuildable cycle state; neither waits for
 * the owner. Pure apart from the state it is given.
 */

/** What a cycle may ask: nothing new while the zero-success hold lasts, otherwise all admitted. */
export function freshnessAdmissionUnderHold(
  admission: DocumentFreshnessAdmission,
  state: FreshnessCycleState,
  now: Date,
): DocumentFreshnessAdmission {
  if (!zeroSuccessHoldActive(state, now)) return admission;
  return {
    ...admission,
    admitted: [],
    standby: [],
    skippedForHold: admission.skippedForHold + admission.admitted.length,
  };
}

function zeroSuccessHoldActive(state: FreshnessCycleState, now: Date): boolean {
  const hold = state.zeroSuccessHold;
  return hold !== undefined && hold !== null && Date.parse(hold.until) > now.getTime();
}

/**
 * The zero-success hold after a cycle: none once a candidate verified today, the active hold while
 * it lasts, otherwise a new hold of one hour doubled per consecutive hold, at most one day.
 */
export function nextFreshnessZeroSuccessHold(
  state: FreshnessCycleState,
  now: Date,
): NonNullable<FreshnessCycleState["zeroSuccessHold"]> | null {
  const zeroSuccess = state.budget.attempts >= ZERO_SUCCESS_ATTEMPTS && state.budget.verified === 0;
  if (!zeroSuccess) return null;
  const previous = state.zeroSuccessHold ?? null;
  if (previous !== null && Date.parse(previous.until) > now.getTime()) return previous;
  const level = previous === null ? 0 : previous.level + 1;
  return {
    since: previous?.since ?? now.toISOString(),
    until: new Date(
      now.getTime() + Math.min(MAXIMUM_ZERO_SUCCESS_BACKOFF, HOUR * 2 ** level),
    ).toISOString(),
    level,
  };
}

/**
 * Whether a pending or held cross-check, a debt retry, the zero-success hold, or the end of a provider's
 * usage pause is due to run now. ADR-0598:
 * a debt retry generates again, so it counts only when today's budget can pay for one candidate,
 * like the ADR-0580 pending review; the day in the fence reopens the stage with a new budget.
 * ADR-0914: a cross-check too counts only when today's budget can pay for its call.
 * ADR-0735: a retry runs only for a finding the stage admits, so a debt counts only while the
 * latest cycle observed its finding (`firstSeen`). A debt whose finding is gone, because the
 * document changed or detection no longer reports it, can never be retried; counting it reopened
 * the stage on every cycle. A change that brings the finding back moves the stage's fence.
 */
export function freshnessBackoffDue(
  state: FreshnessCycleState,
  candidates: readonly DocumentFreshnessCandidateV1[],
  now: Date,
  policy: Pick<DocumentFreshnessPolicy, "maximumTokensPerCandidate" | "maximumTokensPerDay">,
): boolean {
  const hold = state.zeroSuccessHold;
  const day = freshnessCrossCheckDay(state.budget, policy, now);
  return (
    freshnessCrossChecksDue(candidates, day).size > 0 ||
    (policy.maximumTokensPerCandidate <= day.dailyRemaining &&
      (state.debt ?? []).some(
        (debt) =>
          Date.parse(debt.retryAt) <= now.getTime() &&
          Object.hasOwn(state.firstSeen, debt.findingDigest),
      )) ||
    (hold !== undefined && hold !== null && Date.parse(hold.until) <= now.getTime()) ||
    // ADR-0604: a provider's paused reviews resume once the pause ends. This is due once: the
    // stage clears the ended pause (`expireUsagePause`) as soon as it reopens.
    (state.usageUnavailable?.until !== null &&
      state.usageUnavailable?.until !== undefined &&
      Date.parse(state.usageUnavailable.until) <= now.getTime())
  );
}

/**
 * The debt projection of the stored candidates, carried forward from the previous cycle. A cycle
 * passes its observation: a complete one drops the debt of every finding it no longer reports. A
 * finding missing from an observation a bound cut short may still stand, so that observation, like
 * a pass that observed nothing, keeps the debt as it was.
 */
export function nextFreshnessDebt(
  state: FreshnessCycleState,
  candidates: readonly DocumentFreshnessCandidateV1[],
  now: Date,
  observation?: { complete: boolean; findings: readonly { findingDigest: string }[] },
): DocumentFreshnessDebt[] {
  return projectDocumentFreshnessDebt({
    candidates,
    previous: state.debt ?? [],
    now,
    ...(observation?.complete === true
      ? { observed: new Set(observation.findings.map((finding) => finding.findingDigest)) }
      : {}),
  });
}

/** The hold that still pauses new generation, or null. */
export function activeZeroSuccessHold(
  cycle: FreshnessCycleState,
  now: Date,
): { since: string; until: string } | null {
  const hold = cycle.zeroSuccessHold;
  return hold === undefined || hold === null || Date.parse(hold.until) <= now.getTime()
    ? null
    : { since: hold.since, until: hold.until };
}
