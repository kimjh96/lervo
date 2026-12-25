// ADR-0744, "Repeats escalate, for every rule": a break of a rule the owner has since ended asks
// nothing of anyone, so neither an agent's prompt nor the attention report brings it back. The
// turn judgments keep it, and `lervo knowledge rules violations` still lists it. No turn is held and
// no tool call is sent back for it either, so each reads the rules again right before it acts.
import { openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import { TURN_PROMISE_REQUIREMENT_ID } from "@lervo/repository-knowledge";
import {
  readDeliverableKnowledgeRules,
  type DeliverableKnowledgeRules,
} from "@lervo/repository-knowledge-runtime";

import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { noLongerApplies } from "./terminal-launch-carried-rules.js";

type RulesInForce = Pick<
  DeliverableKnowledgeRules,
  "authority" | "rules" | "unreadable" | "emptyHost"
>;

/** The project's owner rules as this host holds them now; it rejects when they cannot be read. */
export type OwnerRulesRead = (root: string) => Promise<RulesInForce>;

const readOwnerRules: OwnerRulesRead = async (root) => {
  const storage = await openReadOnlyKnowledgeStoreStorage(root);
  try {
    return await readDeliverableKnowledgeRules(storage, root);
  } finally {
    await storage.close().catch(() => undefined);
  }
};

/** What a line says of a rule that may have ended, so a repeat is never dropped on a guess. */
export const OWNER_RULE_MAY_HAVE_ENDED =
  "Lervo could not read whether this rule is still in force; if the owner has ended it, nothing here applies.";

/** Whether a rule named by an earlier break still applies; `unknown` when that could not be read. */
export type OwnerRuleStanding = "in_force" | "ended" | "unknown";

/** `read`, for a hook, which waits at most `withinMs` for it: past that no rule's state is known. */
export const ownerRulesReadWithin =
  (withinMs: number, read: OwnerRulesRead = readOwnerRules): OwnerRulesRead =>
  (root) =>
    withinTerminalDeadline(performance.now() + withinMs, "rule_standing", () => read(root));

/**
 * How each rule of `ruleIds` stands now. The rules are read only when an owner rule is named: a
 * promise with no record is Lervo's own requirement (ADR-0747), which no owner ends.
 */
export async function ownerRuleStandings(
  root: string,
  ruleIds: Iterable<string>,
  read: OwnerRulesRead = readOwnerRules,
): Promise<(ruleId: string) => OwnerRuleStanding> {
  const named = [...ruleIds].some((ruleId) => ruleId !== TURN_PROMISE_REQUIREMENT_ID);
  const rules = named ? await read(root).catch(() => null) : null;
  return (ruleId) => {
    if (ruleId === TURN_PROMISE_REQUIREMENT_ID) return "in_force";
    if (rules === null || rules.emptyHost || rules.unreadable.includes(ruleId)) return "unknown";
    if (!noLongerApplies(rules, ruleId)) return "in_force";
    // Rule files belong to one checkout, so a rule absent from this one may be in force in another.
    const held = rules.rules.some((rule) => rule.ruleId === ruleId);
    return held || rules.authority === "store" ? "ended" : "unknown";
  };
}

/** The items whose rule has not ended, each saying so when that could not be read. */
export function itemsOfRulesInForce<Item extends { ruleId: string; instruction: string }>(
  items: readonly Item[],
  standing: (ruleId: string) => OwnerRuleStanding,
): Item[] {
  return items.flatMap((item) => {
    const now = standing(item.ruleId);
    if (now === "ended") return [];
    return now === "in_force"
      ? [item]
      : [{ ...item, instruction: `${item.instruction} ${OWNER_RULE_MAY_HAVE_ENDED}` }];
  });
}
