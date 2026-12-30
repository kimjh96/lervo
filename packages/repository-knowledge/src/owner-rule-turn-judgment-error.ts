// ADR-0924: how often a confirmed violation proved wrong when it was read again. A turn judgment
// and its check are both a model's, so every count of what they confirmed is shown with this. It
// states what one sample held and changes no result.

/** Confirmed violations read again with their whole turn, where they came from, and the outcome. */
export interface OwnerRuleJudgmentErrorSample {
  /** How many owner rules and projects the sample was drawn from. */
  rules: number;
  projects: number;
  reread: number;
  /** The turn did not break the rule. */
  wrong: number;
  /** The reading could not tell. */
  undecided: number;
  measuredOn: string;
}

/**
 * docs/evidence/quality/owner-rule-turn-check-in-turn.md, "First pass": breaks confirmed in whole
 * turns by the check of ADR-1133. The check of a running turn's lines is not in it. A new measurement replaces these numbers
 * there and here together. No rule has a rate of its own, so none is keyed by a rule here.
 */
export const OWNER_RULE_JUDGMENT_ERROR_SAMPLE: Readonly<OwnerRuleJudgmentErrorSample> = {
  rules: 16,
  projects: 2,
  reread: 78,
  wrong: 35,
  undecided: 1,
  measuredOn: "2026-12-30",
};

const { rules, projects, reread, wrong, undecided } = OWNER_RULE_JUDGMENT_ERROR_SAMPLE;

/** One sentence beside a count: a confirmation can be wrong, how often here is unknown. */
export const OWNER_RULE_JUDGMENT_ERROR_TEXT = `A confirmation can be wrong; how often for this rule is unknown. In a sample of ${rules} owner rules from ${projects} projects, checked over whole turns, ${wrong} of ${reread} confirmations read again did not break the rule and ${undecided} could not be told.`;

/** The same, short enough for a one-line summary of a count. */
export const OWNER_RULE_JUDGMENT_ERROR_SUMMARY = `how often wrong for this rule unknown; in a sample of ${rules} rules, ${wrong} of ${reread} wrong, ${undecided} undecided`;
