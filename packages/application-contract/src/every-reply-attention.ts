// ADR-0728 and ADR-0729: what the attention report shows about the owner rules placed in
// `every_reply`: their size at the end of each answer, and whether the language one of them fixes
// agrees with the repository policy's `conversation.language`.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * ADR-0729: a rule placed in `every_reply` fixes a conversation language the policy's
 * `conversation.language` does not name, two placed rules fix different languages, or the policy
 * names a language no placed rule fixes. An agent updates the policy in a reviewed change; Lervo
 * never writes it, and readers keep using the policy's value until it changes.
 *
 * - `rule_differs`: a confirmed rule's language differs from the policy's.
 * - `policy_unset`: a confirmed rule fixes a language and the policy names none.
 * - `no_rule`: the policy names a language and no rule placed in `every_reply` fixes it, so the
 *   endings of ADR-0728 carry no language rule.
 * - `rules_differ`: two confirmed rules fix different languages.
 */
export interface ConversationLanguageMismatchAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "conversation_language_mismatch";
  state: "observed";
  reason: "rule_differs" | "policy_unset" | "no_rule" | "rules_differ";
  /** The policy's `conversation.language`, or null when it names none. */
  policyLanguage: string | null;
  /** Each placed rule whose confirmed derivation fixes a language, with that language. */
  rules: { ruleId: string; language: string }[];
}

/**
 * ADR-0728: the rules that end each prompt answer in full are longer than the threshold; a tool
 * answer carries their titles (ADR-0822). Nothing is cut; the item only says so, and clears once
 * they are at or under it.
 */
export interface EveryReplyRulesLargeAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "every_reply_rules_large";
  state: "observed";
  /** The ending's length in characters, heading included. */
  characters: number;
  threshold: number;
  /** Rules placed in `every_reply`. */
  rules: number;
  /** The three largest placed rules, by delivered length. */
  largest: { ruleId: string; characters: number }[];
  /** Rules with no narrower scope that derivation has not placed in `every_reply`. */
  unplaced: number;
}
