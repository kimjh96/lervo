import type { DurableInstructionCatalogInspection } from "@lervo/repository-knowledge";
import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import { citedRuleJudgmentDue } from "./instruction-capture-cited-rejudge.js";
import { rejudgeCitedWithinBudget } from "./instruction-capture-cited-review.js";
import { heldCaptureReviewDue, reviewHeldWithinBudget } from "./instruction-capture-held-review.js";
import type { InstructionCaptureState } from "./instruction-capture-state.js";

// The passes over rules Lervo already keeps, run after the owner's words in each capture cycle.

/** Whether a held item (ADR-0710) or a rule whose cited section changed (ADR-0809) waits. */
export async function keptRuleWorkDue(
  root: string,
  state: InstructionCaptureState,
  now: Date,
): Promise<boolean> {
  return (await heldCaptureReviewDue(root, state, now)) || (await citedRuleJudgmentDue(root, now));
}

/**
 * After the owner's words, with what the budget leaves: held items are reviewed (ADR-0710) while
 * the cycle has room, then rules whose cited canonical sections changed are judged again (ADR-0809).
 */
export async function reviewKeptRules(
  context: InstructionCaptureContext,
  state: InstructionCaptureState,
  now: Date,
  options: { readCatalog: () => Promise<DurableInstructionCatalogInspection>; heldRoom: boolean },
): Promise<{ deferred: string | null; closedCount: number }> {
  const review = options.heldRoom
    ? await reviewHeldWithinBudget(context, state, now, options.readCatalog)
    : { deferred: null, closedCount: 0 };
  if (review.deferred !== null) return review;
  const cited = await rejudgeCitedWithinBudget(context, state, now, options.readCatalog);
  return { deferred: cited.deferred, closedCount: review.closedCount };
}
