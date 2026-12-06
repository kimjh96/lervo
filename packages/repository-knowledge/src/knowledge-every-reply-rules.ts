// ADR-0728 and ADR-0729: the owner rules placed in `every_reply` end each prompt answer and each
// pre-tool answer, after all other Lervo context, so they sit just before the agent's next line.
// This module holds the provider-neutral parts: which rules of a built set they are, the text that
// ends an answer, and the measures the attention report reads. Nothing here cuts a rule for size.
import type { RepositoryRuleSet, RepositoryRuleSetRule } from "./knowledge-repository-rule-set.js";

/** Above this many characters the endings are reported as `every_reply_rules_large` (ADR-0728). */
export const EVERY_REPLY_RULES_NOTICE_CHARACTERS = 1000;

/** The heading before the rules that end an answer. */
export const EVERY_REPLY_RULES_HEADING = "Owner rules for every reply, in full:";

/** The rules of `set` placed in `every_reply`, in the set's rule ID order. */
export function everyReplyRules(set: Pick<RepositoryRuleSet, "rules">): RepositoryRuleSetRule[] {
  return set.rules.filter((rule) => rule.everyReply === true);
}

/** The text that ends a prompt or tool answer, or null when no rule is placed in `every_reply`. */
export function everyReplyEnding(set: Pick<RepositoryRuleSet, "rules">): string | null {
  const rules = everyReplyRules(set);
  if (rules.length === 0) return null;
  return [EVERY_REPLY_RULES_HEADING, ...rules.map((rule) => rule.block)].join("\n\n");
}

/** What the endings cost each prompt and tool call, for `every_reply_rules_large`. */
export interface EveryReplyRulesMeasure {
  characters: number;
  rules: number;
  /** The three largest rules, by their delivered length. */
  largest: { ruleId: string; characters: number }[];
}

export function everyReplyRulesMeasure(
  set: Pick<RepositoryRuleSet, "rules">,
): EveryReplyRulesMeasure {
  const rules = everyReplyRules(set);
  return {
    characters: everyReplyEnding(set)?.length ?? 0,
    rules: rules.length,
    largest: rules
      .map((rule) => ({ ruleId: rule.ruleId, characters: rule.block.length }))
      .sort(
        (left, right) =>
          right.characters - left.characters || (left.ruleId < right.ruleId ? -1 : 1),
      )
      .slice(0, 3),
  };
}

/**
 * The conversation languages the placed rules fix, each with the rules that fix it, in tag order.
 * Only the conversation language check reads them; readers take the language from the policy.
 */
export function everyReplyFixedLanguages(
  set: Pick<RepositoryRuleSet, "rules">,
): { tag: string; ruleIds: string[] }[] {
  const byTag = new Map<string, string[]>();
  for (const rule of everyReplyRules(set))
    if (rule.fixedLanguage !== undefined)
      byTag.set(rule.fixedLanguage, [...(byTag.get(rule.fixedLanguage) ?? []), rule.ruleId]);
  return [...byTag.entries()]
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([tag, ruleIds]) => ({ tag, ruleIds }));
}
