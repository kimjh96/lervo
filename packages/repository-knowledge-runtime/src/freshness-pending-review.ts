import {
  documentFreshnessHeld,
  stableId,
  withProcessCostScope,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessPolicy,
} from "@lervo/repository-knowledge";

import type { resumePendingFreshnessCrossChecks } from "./freshness-cross-check-schedule.js";
import { deferredWithoutProgress, freshnessDebtSummary } from "./freshness-cycle-observation.js";
import { nextFreshnessDebt } from "./freshness-debt-state.js";
import { appendFreshnessEvent } from "./freshness-events.js";
import type { FreshnessGenerationContext } from "./freshness-generation.js";
import { freshnessReviewDue } from "./freshness-request-pages.js";
import {
  listFreshnessCandidates,
  writeFreshnessCycleState,
  type FreshnessCycleState,
} from "./freshness-state-store.js";
import { reviewUnlessUsagePaused } from "./freshness-usage-pause.js";

/** Whether a stored no-change proposal waits whose review today's budget can pay. */
export const reviewDueAmong = (
  candidates: readonly DocumentFreshnessCandidateV1[],
  state: FreshnessCycleState,
  policy: Parameters<typeof freshnessReviewDue>[2],
) => candidates.some((candidate) => freshnessReviewDue(candidate, state.budget.tokensUsed, policy));

/**
 * The cycle that reviews a no-change proposal an earlier one stored. It observes nothing, so the
 * next cycle does, and it records an event only when something came of it.
 */
export async function reviewPendingAssessment(input: {
  context: FreshnessGenerationContext;
  state: FreshnessCycleState;
  pendingAssessment: DocumentFreshnessCandidateV1;
  /** What the cross-checks before it settled in this cycle. */
  crossChecks: Awaited<ReturnType<typeof resumePendingFreshnessCrossChecks>>;
  policy: DocumentFreshnessPolicy;
  now: Date;
}) {
  const { context, state, pendingAssessment, crossChecks, policy, now } = input;
  const { storage } = context;
  const root = storage.paths.repositoryRoot;
  const review = await withProcessCostScope("review", () =>
    reviewUnlessUsagePaused(context, state, pendingAssessment, {
      now,
      maximumTokens: policy.maximumTokensPerCandidate,
      tokensAvailable: policy.maximumTokensPerDay - state.budget.tokensUsed,
    }),
  );
  if (review.candidate.state === "verified") state.budget.verified += 1;
  const cycleId = stableId("kfcy", [pendingAssessment.candidateId, now.toISOString()]);
  const finalCandidates = await listFreshnessCandidates(root, "set_aside");
  state.summary.awaitingReviewCount = finalCandidates.filter(documentFreshnessHeld).length;
  state.debt = nextFreshnessDebt(state, finalCandidates, now);
  state.summary.debt = freshnessDebtSummary(state.debt);
  const reviewVerified =
    (review.candidate.state === "verified" ? 1 : 0) + crossChecks.verifiedCount;
  // The key stays null, so the next cycle retries the review; only the event is withheld.
  if (
    !deferredWithoutProgress({
      deferred: review.deferred,
      candidateCount: 0,
      verifiedCount: reviewVerified,
      appliedCount: crossChecks.appliedCount,
      tokensObserved: review.tokensObserved + crossChecks.tokensObserved,
    })
  )
    appendFreshnessEvent({
      storage,
      type: "document.freshness.cycle.completed",
      correlationId: cycleId,
      coordinate: null,
      occurredAt: now.toISOString(),
      payload: {
        cycleId,
        findingCount: state.summary.staleCount,
        admittedCount: 0,
        candidateCount: 0,
        verifiedCount: reviewVerified,
        appliedCount: crossChecks.appliedCount,
        skippedForBudget: 0,
        skippedForHold: 0,
        usageObserved: review.tokensObserved + crossChecks.tokensObserved,
        occurredAt: now.toISOString(),
      },
    });
  await writeFreshnessCycleState(root, {
    ...state,
    observationKey: null,
    lastCycleAt: now.toISOString(),
  });
  return {
    status: "completed" as const,
    cycleId,
    findingCount: state.summary.staleCount,
    admittedCount: 0,
    candidateCount: 0,
    verifiedCount: (review.candidate.state === "verified" ? 1 : 0) + crossChecks.verifiedCount,
    appliedCount: crossChecks.appliedCount,
    deferred: review.deferred,
    reviewDue: reviewDueAmong(finalCandidates, state, policy),
  };
}
