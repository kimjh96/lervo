import { inOneOrder } from "@lervo/name-order-contract";
import {
  pendingDocumentFreshnessCrossCheck,
  type DocumentFreshnessCandidateV1,
} from "@lervo/repository-knowledge";

import { applyVerifiedFreshness } from "./freshness-auto-apply.js";
import {
  freshnessCrossCheckPending,
  freshnessCrossChecksDue,
  type FreshnessCrossCheckDay,
} from "./freshness-cross-check-budget.js";
import {
  deferPendingFreshnessCrossCheck,
  runFreshnessCrossCheck,
} from "./freshness-cross-check.js";
import { DocumentFreshnessOperationError } from "./freshness-document-io.js";
import type { FreshnessGenerationContext } from "./freshness-generation.js";
import { writeFreshnessCandidate } from "./freshness-state-store.js";

/**
 * Cycle-level scheduling of Tier 0 cross-checks: re-arming calls whose retry backoff elapsed
 * (ADR-0561) and resuming pending calls in order before any new generation (ADR-0557).
 */

/**
 * ADR-0561: Lervo retries a cross-check that settled as unavailable once its backoff elapsed. The
 * candidate keeps its agreeing rounds and its stored input, and waits for the call again.
 * ADR-0914: a retry today's budget cannot pay for stays held, with its reason and next attempt.
 */
export async function rearmFreshnessCrossChecks(
  context: FreshnessGenerationContext,
  candidates: readonly DocumentFreshnessCandidateV1[],
  day: FreshnessCrossCheckDay,
): Promise<DocumentFreshnessCandidateV1[]> {
  const now = context.now();
  const due = freshnessCrossChecksDue(candidates, day);
  const result: DocumentFreshnessCandidateV1[] = [];
  for (const candidate of candidates) {
    const review = candidate.crossCheckReview;
    if (
      !due.has(candidate.candidateId) ||
      freshnessCrossCheckPending(candidate) ||
      review === undefined
    ) {
      result.push(candidate);
      continue;
    }
    const next: DocumentFreshnessCandidateV1 = {
      ...candidate,
      state: "generated",
      crossCheckReview: {
        ...pendingDocumentFreshnessCrossCheck(review.inputHash),
        retries: (review.retries ?? 0) + 1,
      },
      updatedAt: now.toISOString(),
    };
    await writeFreshnessCandidate(context.storage.paths.repositoryRoot, next);
    result.push(next);
  }
  return result;
}

/**
 * Resumes the pending cross-checks today's budget can pay for, oldest first, until one stays
 * pending for lack of provider capacity. A settled agreement lets Lervo apply when effects allow.
 */
export async function resumePendingFreshnessCrossChecks(input: {
  context: FreshnessGenerationContext;
  candidates: readonly DocumentFreshnessCandidateV1[];
  /** Today's freshness budget; each resumed call is bounded by what remains of it. */
  day: FreshnessCrossCheckDay;
  /** Persists each settled spend before anything else runs, so a later failure cannot lose it. */
  recordSpend: (tokens: number) => Promise<void>;
  autoApply: boolean;
}): Promise<{
  tokensObserved: number;
  verifiedCount: number;
  appliedCount: number;
  disagreements: number;
  pending: boolean;
}> {
  const totals = {
    tokensObserved: 0,
    verifiedCount: 0,
    appliedCount: 0,
    disagreements: 0,
    pending: false,
  };
  const due = freshnessCrossChecksDue(input.candidates, input.day);
  const pending = input.candidates
    .filter((candidate) => freshnessCrossCheckPending(candidate) && due.has(candidate.candidateId))
    .sort((left, right) => inOneOrder(left.createdAt, right.createdAt));
  for (const [index, candidate] of pending.entries()) {
    const result = await runFreshnessCrossCheck({
      context: input.context,
      candidate,
      maximumTokens: input.day.maximumTokensPerCandidate,
      dailyRemaining: Math.max(0, input.day.dailyRemaining - totals.tokensObserved),
      recordSpend: input.recordSpend,
    });
    totals.tokensObserved += result.tokensObserved;
    if (result.status === "pending") {
      totals.pending = true;
      // Candidates this turn could not reach age by the same capacity deferral, each to its bound.
      if (result.candidate.crossCheckReview?.deferrals !== candidate.crossCheckReview?.deferrals)
        for (const waiting of pending.slice(index + 1))
          await deferPendingFreshnessCrossCheck(input.context, waiting);
      break;
    }
    if (result.candidate.state === "rejected") {
      totals.disagreements += 1;
      continue;
    }
    totals.verifiedCount += 1;
    if (!input.autoApply) continue;
    try {
      const applied = await applyVerifiedFreshness(input.context, result.candidate);
      if (applied.state === "applied" || applied.state === "partially_applied")
        totals.appliedCount += 1;
    } catch (error) {
      if (!(error instanceof DocumentFreshnessOperationError)) throw error;
    }
  }
  return totals;
}
