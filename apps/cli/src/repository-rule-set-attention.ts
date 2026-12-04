import type { RepositoryRuleSetMissedAttentionItemV1 } from "@lervo/application-contract";

import type { RepositoryRuleSetMiss } from "./repository-rule-set-misses.js";

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/**
 * ADR-0719: one item while the last day holds a hook's miss of the built set of the rules that
 * apply to every action. Every miss either delivered the whole set or said so in the session, so
 * nothing is the owner's to do; the item keeps the misses visible.
 */
export function repositoryRuleSetMissedAttentionItems(
  misses: readonly RepositoryRuleSetMiss[] | null | undefined,
): RepositoryRuleSetMissedAttentionItemV1[] {
  if (misses === null || misses === undefined || misses.length === 0) return [];
  const reasons: Record<string, number> = {};
  for (const miss of misses) reasons[miss.reason] = (reasons[miss.reason] ?? 0) + 1;
  const undelivered = reasons.unbuildable ?? 0;
  return [
    {
      schemaVersion: 1,
      kind: "repository_rule_set_missed",
      itemId: "repository_rule_set_missed",
      state: "observed",
      count: misses.length,
      firstAt: misses[0]!.at,
      since: misses.at(-1)!.at,
      reasons,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction:
        `Hooks found the built owner rule set unusable ${plural(misses.length, "time")} since ` +
        `${misses[0]!.at} (${Object.entries(reasons)
          .map(([reason, count]) => `${reason} ${count}`)
          .join(", ")}). ` +
        (undelivered === 0
          ? "Each delivered every rule that applies to every action; nothing needs doing."
          : `${plural(undelivered, "session start")} delivered none and told the session to read \`lervo knowledge rules\`; Lervo rebuilds the set at the next hook.`),
    },
  ];
}
