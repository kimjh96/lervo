// ADR-0728 and ADR-0729: the owner rules placed in `every_reply` end each prompt answer and each
// pre-tool answer, after all other Lervo context, so they sit just before the agent's next line.
// ADR-0822: a prompt answer carries them in full and a tool answer by title; ADR-1112: a title comes
// without its rule's ID, and a provider's own notice is answered as a tool is. This module holds the
// provider-neutral parts: which rules of a built set they are, the text that ends an answer, and
// the measures the attention report reads. Nothing here cuts a rule for size.
import type { KnowledgeCarriedRule } from "./knowledge-delivery-selection.js";
import type { RepositoryRuleSet, RepositoryRuleSetRule } from "./knowledge-repository-rule-set.js";
import { knowledgeRuleTitle } from "./knowledge-store-items.js";

/** Above this many characters the endings are reported as `every_reply_rules_large` (ADR-0728). */
export const EVERY_REPLY_RULES_NOTICE_CHARACTERS = 1000;

/** The heading before the rules that end an answer. */
export const EVERY_REPLY_RULES_HEADING = "Owner rules for every reply, in full:";

/**
 * The heading before the rules' titles that end a tool answer (ADR-0822). It names the command that
 * lists each rule with its ID, the way to the source for a subagent, which no prompt gives them to.
 */
export const EVERY_REPLY_RULE_TITLES_HEADING =
  "Owner rules for every reply, by title; prompts carry them in full, `lervo knowledge rules` gives their IDs:";

/**
 * How an ending carries the rules (ADR-0822): `full` at a prompt answer, `titles` at a tool
 * answer, where the same rules already came in full, each with its ID, with the prompt and in the
 * session's set. An ID costs about as many tokens as its title and says nothing there (ADR-1112).
 */
export type EveryReplyEndingForm = "full" | "titles";

/** The rules of `set` placed in `every_reply`, in the set's rule ID order. */
export function everyReplyRules(set: Pick<RepositoryRuleSet, "rules">): RepositoryRuleSetRule[] {
  return set.rules.filter((rule) => rule.everyReply === true);
}

/** The text that ends an answer, and the form it carries each rule in (ADR-0853). */
export interface EveryReplyEnding {
  text: string;
  ruleForms: KnowledgeCarriedRule[];
  /** The rules it carries in full, each with its text's hash, so an observer can look for them. */
  fullRules: Pick<RepositoryRuleSetRule, "ruleId" | "contentHash">[];
}

/**
 * What ends a prompt or tool answer in `form`, or null when no rule is placed in
 * `every_reply`. A rule whose block has no title line comes in full in either form.
 */
export function everyReplyEnding(
  set: Pick<RepositoryRuleSet, "rules">,
  form: EveryReplyEndingForm = "full",
): EveryReplyEnding | null {
  const rules = everyReplyRules(set);
  if (rules.length === 0) return null;
  if (form === "full")
    return {
      text: [EVERY_REPLY_RULES_HEADING, ...rules.map((rule) => rule.block)].join("\n\n"),
      ruleForms: rules.map(({ ruleId }) => ({ ruleId, form: "full" })),
      fullRules: rules.map(({ ruleId, contentHash }) => ({ ruleId, contentHash })),
    };
  const lines: string[] = [];
  const ruleForms: KnowledgeCarriedRule[] = [];
  const fullRules: EveryReplyEnding["fullRules"] = [];
  for (const { ruleId, contentHash, block } of rules) {
    const title = knowledgeRuleTitle(block);
    lines.push(title === null ? block : `- ${title}`);
    ruleForms.push({ ruleId, form: title === null ? "full" : "title" });
    if (title === null) fullRules.push({ ruleId, contentHash });
  }
  return { text: [EVERY_REPLY_RULE_TITLES_HEADING, ...lines].join("\n"), ruleForms, fullRules };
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
    characters: everyReplyEnding(set)?.text.length ?? 0,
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
