// ADR-0853: whether a rule had reached a session before an act, and in which form. Reach is read
// since the session's last context reset: what a launch put in the system prompt survives a
// compaction, and any other delivery counts only from the last recorded session start. A record
// that does not say its forms proves only the rules it loaded whole; the rest is unknown.
import type { KnowledgeRuleForm } from "@lervo/schemas";

import type { RuleDelivery } from "./rule-delivery-reads.js";

/** From the least of a rule to its whole text: one answer may carry a rule in two forms. */
const BY_FULLNESS: readonly KnowledgeRuleForm[] = ["counted", "id", "title", "full"];

export interface RuleReach {
  /**
   * The form in which the rule last reached the session before the act; `not_received` when
   * every answer since the reset says its forms and none carried it; `unknown` otherwise.
   */
  lastForm: KnowledgeRuleForm | "not_received" | "unknown";
  /** Whether the session held the rule's whole text at the act; null when that is unknown. */
  heldInFull: boolean | null;
}

export const UNKNOWN_RULE_REACH: RuleReach = { lastForm: "unknown", heldInFull: null };

/** The records of the answers the session still held at `before`, oldest first. */
function heldDeliveries(
  deliveries: readonly RuleDelivery[],
  before: number,
  resetsAtPrompt: boolean,
): { held: RuleDelivery[]; anchored: boolean } {
  const past = deliveries
    .filter((item) => item.at <= before)
    .sort((left, right) => left.at - right.at);
  const reset = past.findLast(
    (item) => item.trigger === "session_start" || (resetsAtPrompt && item.trigger === "prompt"),
  );
  const held = past.filter(
    (item) =>
      item.trigger === "launch" ||
      reset === undefined ||
      item.at >= reset.at ||
      item.turnDigest === reset.turnDigest,
  );
  return { held, anchored: reset !== undefined || held.some((item) => item.trigger === "launch") };
}

/** How `ruleId` had reached one session by `before`, from that session's deliveries. */
export function ruleReachBefore(input: {
  deliveries: readonly RuleDelivery[];
  ruleId: string;
  before: number;
  /** The provider gives no signal of a context reset, so each prompt counts as one. */
  resetsAtPrompt: boolean;
}): RuleReach {
  const { held, anchored } = heldDeliveries(input.deliveries, input.before, input.resetsAtPrompt);
  const formsIn = (item: RuleDelivery): KnowledgeRuleForm[] => [
    ...(item.loadedRuleIds.includes(input.ruleId) ? (["full"] as const) : []),
    ...(item.ruleForms ?? []).flatMap(({ ruleId, form }) => (ruleId === input.ruleId ? form : [])),
  ];
  const everyFormKnown = anchored && held.every((item) => item.ruleForms !== null);
  const full = held.some((item) => formsIn(item).includes("full"));
  const heldInFull = full ? true : everyFormKnown ? false : null;
  const last = held.findLast((item) => item.ruleForms === null || formsIn(item).length > 0);
  if (last === undefined)
    return { lastForm: everyFormKnown ? "not_received" : "unknown", heldInFull };
  // Every record of the same answer: the fullest form it carried is the one the session got.
  const forms = held.filter((item) => item.turnDigest === last.turnDigest).flatMap(formsIn);
  return {
    lastForm: BY_FULLNESS.findLast((form) => forms.includes(form)) ?? "unknown",
    heldInFull,
  };
}
