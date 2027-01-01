// ADR-0743, "Rules no point checks are shown to the owner": one `owner_rule_unenforced` item per
// repository while an owner rule in force has no machine point checking it, read from each rule's
// enforcement profile in the store. The owner reads it; it never blocks and asks for no answer.
import type { OwnerRuleUnenforcedAttentionItemV1 } from "@lervo/application-contract";
import { inOneOrder } from "@lervo/name-order-contract";
import {
  knowledgeRuleUncoveredActions,
  knowledgeRuleUnenforced,
} from "@lervo/repository-knowledge";
import {
  readReportedRules,
  reportedRuleInForce,
  type ReportedRules,
} from "@lervo/repository-knowledge-runtime";

type UnenforcedRule = OwnerRuleUnenforcedAttentionItemV1["rules"][number];

/** The item, or none while every rule in force has a machine point or a permission or policy. */
export function ownerRuleUnenforcedItems(
  reported: ReportedRules,
): OwnerRuleUnenforcedAttentionItemV1[] {
  const rules: UnenforcedRule[] = [
    ...reported.rules.filter(reportedRuleInForce).flatMap((rule): UnenforcedRule[] => {
      const reason = knowledgeRuleUnenforced(rule.enforcement, rule.scope.actions);
      return reason === null
        ? []
        : [
            {
              ruleId: rule.ruleId,
              title: rule.title,
              reason,
              noMechanism: [...(rule.enforcement?.noMechanism ?? [])],
              uncoveredActions: knowledgeRuleUncoveredActions(rule.scope.actions, rule.enforcement),
            },
          ];
    }),
    ...reported.unreadable.map((ruleId): UnenforcedRule => ({
      ruleId,
      title: "",
      reason: "unreadable",
      noMechanism: [],
      uncoveredActions: [],
    })),
  ].sort((left, right) => inOneOrder(left.ruleId, right.ruleId));
  if (rules.length === 0) return [];
  const counts = new Map<string, number>();
  for (const rule of rules) counts.set(rule.reason, (counts.get(rule.reason) ?? 0) + 1);
  return [
    {
      schemaVersion: 1,
      kind: "owner_rule_unenforced",
      itemId: "owner_rule_unenforced",
      state: "observed",
      actionOwner: "user",
      requiresUserAction: false,
      blocking: false,
      rules,
      unreadableStore: null,
      instruction: `${rules.length} owner rule${rules.length === 1 ? " has" : "s have"} no machine point that checks ${rules.length === 1 ? "it" : "them"} (${[
        ...counts,
      ]
        .map(([reason, count]) => `${reason} ${count}`)
        .join(", ")}). Read each rule's points with \`lervo knowledge rules enforcement\`.`,
    },
  ];
}

/** The code the item names for rules that could not be read: the error's own, or a generic one. */
export function unreadableStoreCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code !== "" ? code : "knowledge_store_unreadable";
}

/**
 * The repository's item. Rules that cannot be read raise it too, with the error's code: no item
 * would read as every rule checked, a pass for a check that never ran (rule_71ba2fb3).
 */
export async function readOwnerRuleUnenforcedAttention(
  repositoryRoot: string,
): Promise<OwnerRuleUnenforcedAttentionItemV1[]> {
  const reported = await readReportedRules(repositoryRoot).catch(unreadableStoreCode);
  if (typeof reported !== "string") return ownerRuleUnenforcedItems(reported);
  return [
    {
      schemaVersion: 1,
      kind: "owner_rule_unenforced",
      itemId: "owner_rule_unenforced",
      state: "observed",
      actionOwner: "user",
      requiresUserAction: false,
      blocking: false,
      rules: [],
      unreadableStore: reported,
      instruction: `Lervo could not read the owner rules and their enforcement profiles (${reported}), so which rules no machine point checks is not known. \`lervo knowledge rules enforcement\` shows the error.`,
    },
  ];
}

/** The owner reads it; a point added to a rule's profile clears the rule from it. */
export function ownerRuleUnenforcedStep(_item: OwnerRuleUnenforcedAttentionItemV1) {
  return {
    actor: "owner",
    waitingSince: null,
    recommendation:
      "None asked: read which rules no point checks, and add a point where one can check the rule",
    inspectCommand: "lervo knowledge rules enforcement",
  };
}

/** The one-line summary the attention report prints. */
export function ownerRuleUnenforcedSummary(item: OwnerRuleUnenforcedAttentionItemV1): string {
  if (item.unreadableStore !== null) return `owner rules not read (${item.unreadableStore})`;
  return item.rules
    .map((rule) => {
      const notes = [
        ...(rule.reason === "scope_uncovered"
          ? rule.uncoveredActions.map((action) => `${action}: no point`)
          : []),
        ...rule.noMechanism.map((point) => `${point}: no_mechanism`),
      ];
      return `${rule.ruleId} ${rule.reason}${notes.length === 0 ? "" : ` (${notes.join(", ")})`}`;
    })
    .join(" · ");
}
