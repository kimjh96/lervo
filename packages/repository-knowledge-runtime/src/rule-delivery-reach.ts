// ADR-0853: whether a rule had reached a session before an act, and in which form. Every delivery
// names when the session's context was last emptied, so reach is read since the latest start any of
// them names. What a launch put in the system prompt survives an emptied context until another
// launch replaces it: the hooks record the running launch's rules again in each emptied context, so
// a launch recorded there is the only one that counts, and within one context a launch names the
// rules it no longer carries (ADR-0949). Without a known start only a launch proves anything, and a
// record that does not say its forms proves only the rules it loaded whole; the rest is unknown.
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

/** The launch records whose rules the system prompt may still hold, by what later ones say. */
function launchesHolding(
  past: readonly RuleDelivery[],
  ruleId: string,
  startedAt: number | null,
): RuleDelivery[] {
  const launches = past.filter((item) => item.trigger === "launch");
  const inContext = launches.filter((item) => startedAt !== null && item.at >= startedAt);
  const running = inContext.length > 0 ? inContext : launches;
  return running.slice(running.findLastIndex((item) => item.droppedRuleIds.includes(ruleId)) + 1);
}

/** How `ruleId` had reached one session by `before`, from that session's deliveries. */
export function ruleReachBefore(input: {
  deliveries: readonly RuleDelivery[];
  ruleId: string;
  before: number;
}): RuleReach {
  const past = input.deliveries
    .filter((item) => item.at <= input.before)
    .sort((left, right) => left.at - right.at);
  const starts = past.flatMap((item) => item.contextStartedAt ?? []);
  const startedAt = starts.length === 0 ? null : Math.max(...starts);
  const launches = launchesHolding(past, input.ruleId, startedAt);
  const held = past.filter((item) =>
    item.trigger === "launch"
      ? launches.includes(item)
      : startedAt !== null && item.at >= startedAt,
  );
  const formsIn = (item: RuleDelivery): KnowledgeRuleForm[] => [
    ...(item.loadedRuleIds.includes(input.ruleId) ? (["full"] as const) : []),
    ...(item.ruleForms ?? []).flatMap(({ ruleId, form }) => (ruleId === input.ruleId ? form : [])),
  ];
  const everyFormKnown = startedAt !== null && held.every((item) => item.ruleForms !== null);
  const full = held.some((item) => formsIn(item).includes("full"));
  const heldInFull = full ? true : everyFormKnown ? false : null;
  // Without a known start, a delivery that is not the launch's may be the last or already gone.
  if (startedAt === null && held.length < past.length) return { lastForm: "unknown", heldInFull };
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
