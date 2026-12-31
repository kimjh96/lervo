import { inOneOrder } from "@lervo/name-order-contract";
import {
  documentFreshnessCrossCheckRetryAt,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessPolicy,
} from "@lervo/repository-knowledge";

import type { FreshnessCycleState } from "./freshness-state-store.js";

/**
 * What a Tier 0 cross-check may cost and when the daily budget lets it run. The stage's fence, the
 * re-arming of retries, and every surface that names a next attempt read the same answer. Pure.
 */

const DAY = 86_400_000;

type FreshnessTokenPolicy = Pick<
  DocumentFreshnessPolicy,
  "maximumTokensPerCandidate" | "maximumTokensPerDay"
>;

/** Today's freshness budget as a cross-check reads it. */
export interface FreshnessCrossCheckDay {
  now: Date;
  maximumTokensPerCandidate: number;
  dailyRemaining: number;
}

/** The UTC day a freshness budget is kept for. */
export function freshnessBudgetDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** What is left today; a budget recorded on an earlier day has spent nothing of this one. */
export function freshnessCrossCheckDay(
  budget: Pick<FreshnessCycleState["budget"], "day" | "tokensUsed">,
  policy: FreshnessTokenPolicy,
  now: Date,
): FreshnessCrossCheckDay {
  const tokensUsed = budget.day === freshnessBudgetDay(now) ? budget.tokensUsed : 0;
  return {
    now,
    maximumTokensPerCandidate: policy.maximumTokensPerCandidate,
    dailyRemaining: Math.max(0, policy.maximumTokensPerDay - tokensUsed),
  };
}

/**
 * The most one call of the candidate's current round can be charged. ADR-0766: generation and the
 * first round share one candidate budget; the second agreement ADR-0561 requires brings one more,
 * so a round has one candidate budget for each round asked so far, its own included. ADR-0914: a
 * call that settled without an answer stays charged to the day, but takes nothing from the round's
 * retry. One call is charged at most one candidate budget, which every day that admits the stage
 * can pay, so a round never waits for a day larger than the daily budget.
 */
export function freshnessCrossCheckCallBound(
  candidate: Pick<
    DocumentFreshnessCandidateV1,
    "crossCheckRounds" | "crossCheckUnansweredTokens" | "tokensObserved"
  >,
  maximumTokensPerCandidate: number,
): number {
  const roundBudget =
    maximumTokensPerCandidate * ((candidate.crossCheckRounds?.length ?? 0) + 1) +
    (candidate.crossCheckUnansweredTokens ?? 0);
  return Math.min(Math.max(0, roundBudget - candidate.tokensObserved), maximumTokensPerCandidate);
}

export function freshnessCrossCheckPending(
  candidate: Pick<DocumentFreshnessCandidateV1, "state" | "crossCheckReview">,
): boolean {
  return candidate.state === "generated" && candidate.crossCheckReview?.status === "pending";
}

/**
 * When the candidate's next cross-check call can run: a pending call at once, a retry once its
 * backoff ended (ADR-0561), and either not before the next UTC day while today's budget cannot pay
 * for the call (ADR-0914). Null when the candidate waits for no call.
 */
export function freshnessCrossCheckNextCall(
  candidate: DocumentFreshnessCandidateV1,
  day: FreshnessCrossCheckDay,
): { at: Date; waitsForDailyBudget: boolean } | null {
  const ready = freshnessCrossCheckPending(candidate)
    ? new Date(candidate.updatedAt)
    : documentFreshnessCrossCheckRetryAt(candidate);
  if (ready === null) return null;
  const nextDay = new Date(Date.parse(freshnessBudgetDay(day.now)) + DAY);
  const waitsForDailyBudget =
    ready < nextDay &&
    freshnessCrossCheckCallBound(candidate, day.maximumTokensPerCandidate) > day.dailyRemaining;
  return { at: waitsForDailyBudget ? nextDay : ready, waitsForDailyBudget };
}

/**
 * The cross-check calls today's budget can pay for together, by candidate: the pending ones first,
 * then the retries whose backoff ended, each oldest first. A call too large for what is left waits
 * for the next day and takes nothing from the smaller ones after it.
 */
export function freshnessCrossChecksDue(
  candidates: readonly DocumentFreshnessCandidateV1[],
  day: FreshnessCrossCheckDay,
): ReadonlySet<string> {
  const ordered = [...candidates].sort(
    (left, right) =>
      Number(freshnessCrossCheckPending(right)) - Number(freshnessCrossCheckPending(left)) ||
      inOneOrder(left.createdAt, right.createdAt),
  );
  const due = new Set<string>();
  let dailyRemaining = day.dailyRemaining;
  for (const candidate of ordered) {
    const next = freshnessCrossCheckNextCall(candidate, { ...day, dailyRemaining });
    if (next === null || next.at > day.now) continue;
    due.add(candidate.candidateId);
    dailyRemaining -= freshnessCrossCheckCallBound(candidate, day.maximumTokensPerCandidate);
  }
  return due;
}
