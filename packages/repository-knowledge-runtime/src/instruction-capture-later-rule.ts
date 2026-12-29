// ADR-1084: the rules of the owner's later words that keep another rule out of force, as a held
// rule and an intake result name them. The rule's private source has the words themselves.
import type { LaterRuleConflict } from "@lervo/repository-knowledge";

import { newestSaidAt, readRuleSource } from "./instruction-capture-rule-source.js";
import { generatedRuleIdOf } from "./instruction-store-planning.js";

/**
 * Why the later rule wins. `contradicts`: the independent check found that the two conflict.
 * `would_be_replaced`: storing the rule would end one the owner stated later. `not_compared`: the
 * owner stated it after the rule's words, and no check has compared the two.
 */
export type LaterRuleReason = "contradicts" | "would_be_replaced" | "not_compared";

export interface NamedLaterRule {
  ruleId: string;
  /** When the owner said the newest words behind it; null when this Mac does not know. */
  saidAt: string | null;
  reason: LaterRuleReason;
  /** The later rule's text that conflicts; null when no check quoted it. */
  laterText: string | null;
  /** The text of the rule kept out of force that conflicts; null when no check quoted it. */
  ruleText: string | null;
}

async function named(root: string, rule: Omit<NamedLaterRule, "saidAt">): Promise<NamedLaterRule> {
  const source = await readRuleSource(root, rule.ruleId);
  return { ...rule, saidAt: source === null ? null : newestSaidAt(source.messages) };
}

/** The later rules the independent check named; empty when it named none, so it is unknown. */
export async function contradictedLaterRules(
  root: string,
  conflicts: readonly LaterRuleConflict[],
): Promise<NamedLaterRule[]> {
  return Promise.all(
    conflicts.flatMap(({ path, laterText, ruleText }) => {
      const ruleId = generatedRuleIdOf(path);
      return ruleId === undefined
        ? []
        : [named(root, { ruleId, reason: "contradicts", laterText, ruleText })];
    }),
  );
}

/** Later rules Lervo found itself, by when the owner said them; no text was compared. */
export async function laterRulesById(
  root: string,
  ruleIds: readonly string[],
  reason: Exclude<LaterRuleReason, "contradicts">,
): Promise<NamedLaterRule[]> {
  return Promise.all(
    ruleIds.map((ruleId) => named(root, { ruleId, reason, laterText: null, ruleText: null })),
  );
}
