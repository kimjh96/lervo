// ADR-0922: how often a confirmed violation proved wrong when it was read again. A turn judgment
// and its check are both a model's, so every count of what they confirmed is shown with this. It
// states what one measurement found and changes no result.
import { TURN_PROMISE_REQUIREMENT_ID } from "./turn-promise-requirement.js";

/** Confirmed violations read again with their whole turn, and what the reading found. */
export interface OwnerRuleJudgmentError {
  reread: number;
  /** The turn did not break the rule. */
  wrong: number;
  /** The reading could not tell. */
  undecided: number;
  measuredOn: string;
}

/**
 * docs/evidence/quality/owner-rule-turn-judge-error.md: installed confirmations of four owner rules
 * in the Lervo repository. A new measurement replaces these numbers there and here together.
 */
const OWNER_RULE_JUDGMENT_ERROR: OwnerRuleJudgmentError = {
  reread: 64,
  wrong: 16,
  undecided: 3,
  measuredOn: "2026-12-24",
};

/** The measured error for a rule's confirmed violations; null where none was measured. */
export function ownerRuleJudgmentError(ruleId: string): OwnerRuleJudgmentError | null {
  // The promise requirement is Lervo's own, judged by its own text, and was not in the sample.
  return ruleId === TURN_PROMISE_REQUIREMENT_ID ? null : OWNER_RULE_JUDGMENT_ERROR;
}

/** One sentence for a reader of a count: what was measured, never a rate for this rule. */
export function ownerRuleJudgmentErrorText(ruleId: string): string {
  const error = ownerRuleJudgmentError(ruleId);
  return error === null
    ? "How often such a confirmation is wrong in the installed product is unknown."
    : `A confirmation can be wrong: of ${error.reread} read again, ${error.wrong} broke no rule and ${error.undecided} could not be told.`;
}

/** The same measurement, short enough for a one-line summary of a count. */
export function ownerRuleJudgmentErrorSummary(ruleId: string): string {
  const error = ownerRuleJudgmentError(ruleId);
  return error === null
    ? "how often wrong unknown"
    : `${error.wrong} of ${error.reread} confirmations read again were wrong`;
}
