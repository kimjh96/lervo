import {
  documentFreshnessHeld,
  documentFreshnessPolicy,
  loadRepositoryKnowledgePolicy,
  type DocumentFreshnessCandidateV1,
} from "@lervo/repository-knowledge";

import {
  freshnessCrossCheckDay,
  freshnessCrossCheckNextCall,
  freshnessCrossCheckPending,
  type FreshnessCrossCheckDay,
} from "./freshness-cross-check-budget.js";
import type { FreshnessCycleState } from "./freshness-state-store.js";

/** A held candidate with when Lervo runs its next cross-check, as every surface shows it. */
export type HeldFreshnessCandidate = DocumentFreshnessCandidateV1 & {
  /** Null when no call waits for a time: the next cycle finishes or regenerates the candidate. */
  retryAt: string | null;
  /** ADR-0914: whether `retryAt` is the next daily budget; null when the budget is unreadable. */
  waitsForDailyBudget: boolean | null;
};

/**
 * The candidates Lervo holds, in the given order, each with its next attempt. `root` is where the
 * policy that sets the budget is read; it is read only when something is held. A policy that cannot
 * be read hides no candidate: its budget is then unknown, not affordable.
 */
export async function heldFreshnessCandidates(input: {
  root: string;
  candidates: readonly DocumentFreshnessCandidateV1[];
  budget: FreshnessCycleState["budget"];
  now: Date;
}): Promise<HeldFreshnessCandidate[]> {
  const held = input.candidates.filter(documentFreshnessHeld);
  if (held.length === 0) return [];
  const policy = await loadRepositoryKnowledgePolicy(input.root).then(
    documentFreshnessPolicy,
    () => null,
  );
  const day = policy === null ? null : freshnessCrossCheckDay(input.budget, policy, input.now);
  return held.map((candidate) => ({ ...candidate, ...nextAttempt(candidate, day, input.now) }));
}

function nextAttempt(
  candidate: DocumentFreshnessCandidateV1,
  day: FreshnessCrossCheckDay | null,
  now: Date,
): Pick<HeldFreshnessCandidate, "retryAt" | "waitsForDailyBudget"> {
  // An unreadable budget leaves only the backoff known; a zero bound asks nothing of the day.
  const next = freshnessCrossCheckNextCall(
    candidate,
    day ?? { now, maximumTokensPerCandidate: 0, dailyRemaining: 0 },
  );
  if (next === null) return { retryAt: null, waitsForDailyBudget: false };
  const waitsForDailyBudget = day === null ? null : next.waitsForDailyBudget;
  // A pending call that can run runs in the next cycle; when it was armed is not an attempt time.
  const runsNextCycle = freshnessCrossCheckPending(candidate) && !next.waitsForDailyBudget;
  return { retryAt: runsNextCycle ? null : next.at.toISOString(), waitsForDailyBudget };
}
