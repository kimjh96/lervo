// ADR-1025: what a finding's provider calls spent, on disk as each answer comes. A turn makes
// several calls, so one that dies between two must lose neither the answers nor the tokens.
import type { FreshnessPageAnswers } from "./freshness-candidate-request.js";
import { writeFreshnessCycleState, type FreshnessCycleState } from "./freshness-state-store.js";

/** Stores one answered call's tokens, with the pages answered so far when the answer is a page's. */
export type RecordFreshnessSpend = (
  tokens: number,
  pageAnswers?: FreshnessPageAnswers,
) => Promise<void>;

/**
 * The spend of one finding's calls, or of one review. `record` stores each answer's tokens at once,
 * and `settle` adds what the calls spent beyond that, such as an abandoned call's bound, so no
 * token is counted twice. The stored state names no observation: a cycle after a death never reads
 * as unchanged.
 */
export function freshnessSpendRecord(root: string, state: FreshnessCycleState, digest?: string) {
  let recorded = 0;
  const record: RecordFreshnessSpend = async (tokens, pageAnswers) => {
    recorded += tokens;
    state.budget.tokensUsed += tokens;
    if (digest !== undefined && pageAnswers !== undefined)
      state.pageAnswers = { ...state.pageAnswers, [digest]: pageAnswers };
    await writeFreshnessCycleState(root, { ...state, observationKey: null });
  };
  return {
    record,
    /** Returns the whole spend; without `total`, only what was recorded is known. */
    settle(total = recorded): number {
      state.budget.tokensUsed += total - recorded;
      recorded = total;
      return total;
    },
  };
}
