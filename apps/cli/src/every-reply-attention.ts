// ADR-0728 and ADR-0729: attention items about the owner rules placed in `every_reply`. The size
// notice says when their endings grow past the threshold; nothing is ever cut. The language check
// compares the language a placed rule fixes with the policy's `conversation.language`, which is the
// only language Lervo reads; Lervo never writes the policy, an agent updates it in a reviewed change.
import type {
  ConversationLanguageMismatchAttentionItemV1,
  EveryReplyRulesLargeAttentionItemV1,
} from "@lervo/application-contract";
import {
  EVERY_REPLY_RULES_NOTICE_CHARACTERS,
  everyReplyFixedLanguages,
  everyReplyRules,
  everyReplyRulesMeasure,
  loadRepositoryKnowledgePolicy,
  type RepositoryRuleSet,
} from "@lervo/repository-knowledge";

import { loadRepositoryRuleSet } from "./terminal-repository-rule-set.js";

type EveryReplyAttentionItem =
  ConversationLanguageMismatchAttentionItemV1 | EveryReplyRulesLargeAttentionItemV1;

const BASE = {
  schemaVersion: 1,
  state: "observed",
  actionOwner: "agent",
  requiresUserAction: false,
  blocking: false,
} as const;

/** `every_reply_rules_large` while the endings are longer than the threshold. */
export function everyReplyRulesLargeItems(
  set: Pick<RepositoryRuleSet, "rules">,
): EveryReplyRulesLargeAttentionItemV1[] {
  const measure = everyReplyRulesMeasure(set);
  if (measure.characters <= EVERY_REPLY_RULES_NOTICE_CHARACTERS) return [];
  const unplaced = set.rules.length - everyReplyRules(set).length;
  return [
    {
      ...BASE,
      kind: "every_reply_rules_large",
      itemId: "every_reply_rules_large",
      ...measure,
      threshold: EVERY_REPLY_RULES_NOTICE_CHARACTERS,
      unplaced,
      instruction: `The owner rules for every reply add ${measure.characters} characters to each prompt and tool answer, above ${EVERY_REPLY_RULES_NOTICE_CHARACTERS}; the largest are ${measure.largest.map((rule) => `${rule.ruleId} (${rule.characters})`).join(", ")}. Nothing is cut. Ask the owner whether each still governs every reply, or narrow one with \`lervo knowledge rules restore <rule-id> --scope\` only when its scope was wrongly derived.`,
    },
  ];
}

/** The policy's language as a BCP 47 primary subtag, or null when it names none. */
function primaryTag(language: string | null): string | null {
  return language === null ? null : language.split("-")[0]!.toLowerCase();
}

/**
 * `conversation_language_mismatch` when a confirmed rule's language differs from the policy's,
 * when the policy names none while a rule fixes one, when the policy names one no placed rule
 * fixes, or when two placed rules fix different languages. None when they agree.
 */
export function conversationLanguageMismatchItems(input: {
  set: Pick<RepositoryRuleSet, "rules">;
  policyLanguage: string | null;
}): ConversationLanguageMismatchAttentionItemV1[] {
  const fixed = everyReplyFixedLanguages(input.set);
  const policy = primaryTag(input.policyLanguage);
  const rules = fixed.flatMap(({ tag, ruleIds }) =>
    ruleIds.map((ruleId) => ({ ruleId, language: tag })),
  );
  const reason: ConversationLanguageMismatchAttentionItemV1["reason"] | null =
    fixed.length > 1
      ? "rules_differ"
      : fixed.length === 1 && policy === null
        ? "policy_unset"
        : fixed.length === 1 && fixed[0]!.tag !== policy
          ? "rule_differs"
          : fixed.length === 0 && policy !== null
            ? "no_rule"
            : null;
  if (reason === null) return [];
  const named = rules.map((rule) => `${rule.ruleId} (${rule.language})`).join(", ");
  const policyText = input.policyLanguage === null ? "names none" : `names ${input.policyLanguage}`;
  const instruction =
    reason === "no_rule"
      ? `The policy's conversation.language names ${input.policyLanguage}, but no owner rule placed in every_reply fixes the conversation language, so no language rule ends the prompt and tool answers. Derivation places rules in its usual order; check \`lervo knowledge rules\` for the language rule, and change the policy only if the owner's rule changed.`
      : reason === "rules_differ"
        ? `Owner rules placed in every_reply fix different conversation languages: ${named}; the policy ${policyText}. Ask the owner which holds, then update .lervo/knowledge/policy.yaml in a reviewed change. Readers keep using the policy's value until it changes.`
        : `The owner rule ${named} fixes the conversation language, and .lervo/knowledge/policy.yaml conversation.language ${policyText}. Update the policy in a reviewed change; Lervo never writes it, and readers keep using its value until it changes.`;
  return [
    {
      ...BASE,
      kind: "conversation_language_mismatch",
      itemId: "conversation_language_mismatch",
      reason,
      policyLanguage: input.policyLanguage,
      rules,
      instruction,
    },
  ];
}

/** The policy's `conversation.language` (ADR-0726), read only; null when it names none. */
async function policyConversationLanguage(repositoryRoot: string): Promise<string | null> {
  const policy = (await loadRepositoryKnowledgePolicy(repositoryRoot)) as {
    conversation?: { language?: unknown };
  };
  const language = policy.conversation?.language;
  return typeof language === "string" && language !== "" ? language : null;
}

/**
 * Both items for the repository, from the built set and the policy. A set that cannot be read
 * yields none here; its miss is `repository_rule_set_missed`.
 */
export async function readEveryReplyAttention(
  repositoryRoot: string,
  now: Date,
): Promise<EveryReplyAttentionItem[]> {
  const [{ set }, policyLanguage] = await Promise.all([
    loadRepositoryRuleSet({
      evidenceRoot: repositoryRoot,
      executionRoot: repositoryRoot,
      hook: "attention",
      now,
      record: false,
    }),
    policyConversationLanguage(repositoryRoot),
  ]);
  if (set === null) return [];
  return [
    ...conversationLanguageMismatchItems({ set, policyLanguage }),
    ...everyReplyRulesLargeItems(set),
  ];
}

/** Who acts on an item: an agent in a reviewed change; nothing waits on the owner. */
export function everyReplyStep(item: EveryReplyAttentionItem) {
  return item.kind === "conversation_language_mismatch"
    ? {
        actor: "working agent",
        waitingSince: null,
        recommendation:
          item.reason === "no_rule"
            ? "None until derivation places the language rule; change the policy only if the owner's rule changed"
            : "Update conversation.language in .lervo/knowledge/policy.yaml in a reviewed change",
        inspectCommand: "lervo knowledge rules",
      }
    : {
        actor: "working agent",
        waitingSince: null,
        recommendation:
          "None: nothing is cut; narrow a rule only when its scope was wrongly derived",
        inspectCommand: "lervo knowledge rules",
      };
}
