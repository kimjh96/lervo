// ADR-0809: an owner rule whose cited canonical section changed and that the independent check
// found no longer states what the section says. The rule stays in force; an agent restates it from
// the owner's words and the changed sections, or retires it.
import type { CitedSectionDivergedAttentionItemV1 } from "@lervo/application-contract";
import type { divergedCitedRules } from "@lervo/repository-knowledge-runtime";

import { boundedAttentionLine } from "./attention-line.js";

export type DivergedCitedRule = Awaited<ReturnType<typeof divergedCitedRules>>[number];

/** One item per diverged rule, titled from the rules in force. */
export function citedSectionDivergedItems(
  rules: readonly DivergedCitedRule[] | undefined,
  inForce: readonly { ruleId: string; title: string }[],
): CitedSectionDivergedAttentionItemV1[] {
  return (rules ?? []).map((rule) =>
    citedSectionDivergedItem(rule, inForce.find((entry) => entry.ruleId === rule.ruleId)?.title),
  );
}

function citedSectionDivergedItem(
  rule: DivergedCitedRule,
  title: string | undefined,
): CitedSectionDivergedAttentionItemV1 {
  const reasons = rule.sections
    .map((section) => `${section.path} — ${section.heading}: ${section.reasonIds.join(", ")}`)
    .join("; ");
  return {
    schemaVersion: 1,
    kind: "cited_section_diverged",
    itemId: `cited_section_diverged_${rule.ruleId}`,
    state: "lervo_debt",
    ruleId: rule.ruleId,
    title: title ?? rule.ruleId,
    sections: rule.sections.map(({ path, heading, reasonIds }) => ({ path, heading, reasonIds })),
    divergedAt: rule.sections.map((section) => section.at).sort()[0]!,
    actionOwner: "agent",
    requiresUserAction: false,
    blocking: false,
    instruction: boundedAttentionLine(
      `Lervo debt: a document section this owner rule takes its content from changed, and the independent check found the rule no longer states what it says (${reasons}). The rule stays in force. Read it with lervo knowledge rules show ${rule.ruleId}, then restate it with the owner's words and the sections through lervo knowledge instruction intake, or retire it.`,
    ),
  };
}

/** Until Lervo restates such a rule itself, an agent does, as with a held rule. */
export function citedSectionDivergedStep(item: CitedSectionDivergedAttentionItemV1) {
  return {
    actor: "agent",
    waitingSince: item.divergedAt,
    recommendation: "Restate the rule from the owner's words and the changed sections",
    inspectCommand: `lervo knowledge rules show ${item.ruleId}`,
  };
}
