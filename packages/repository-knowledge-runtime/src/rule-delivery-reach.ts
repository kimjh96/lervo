// ADR-0853: whether a rule had reached a session before an act, and in which form. Every delivery
// names when the session's context was last emptied, so reach is read since the latest start any of
// them names. What a launch put in the system prompt survives an emptied context until another
// launch replaces it: the hooks record the running launch's rules again in each emptied context, so
// a launch recorded there is the only one that counts, and within one context a launch names the
// rules it no longer carries (ADR-0949). Without a known start only a launch proves anything, and a
// record that does not say its forms proves only the rules it loaded whole; the rest is unknown.
// A subagent has a context of its own, so only what went to the session's own counts (ADR-1021): the
// acts asked about are the session's, since the turn judgment reads no subagent's lines. A record
// that does not say whose it was makes the answer unknown wherever it could have changed it.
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

/** Every form in which one record carried the rule. */
function formsIn(item: RuleDelivery, ruleId: string): KnowledgeRuleForm[] {
  return [
    ...(item.loadedRuleIds.includes(ruleId) ? (["full"] as const) : []),
    ...(item.ruleForms ?? []).flatMap((listed) => (listed.ruleId === ruleId ? listed.form : [])),
  ];
}

function latestStart(items: readonly RuleDelivery[]): number | null {
  const starts = items.flatMap((item) => item.contextStartedAt ?? []);
  return starts.length === 0 ? null : Math.max(...starts);
}

/** Whether a record of an unknown context, if it was the session's own, could change its reach. */
function couldChangeReach(item: RuleDelivery, ruleId: string, startedAt: number | null): boolean {
  if (startedAt === null) return true;
  if (item.at < startedAt) return false;
  return (
    (item.contextStartedAt ?? startedAt) > startedAt ||
    item.ruleForms === null ||
    formsIn(item, ruleId).length > 0
  );
}

/**
 * How `ruleId` had reached a session's own context by `before`, from every delivery of that
 * session. A `recall` carries memory and never a rule, so it says nothing here.
 */
export function ruleReachBefore(input: {
  deliveries: readonly RuleDelivery[];
  ruleId: string;
  before: number;
}): RuleReach {
  const possible = input.deliveries
    .filter(
      (item) => item.at <= input.before && item.context !== "subagent" && item.trigger !== "recall",
    )
    .sort((left, right) => left.at - right.at);
  const past = possible.filter((item) => item.context === "session");
  const startedAt = latestStart(past);
  if (
    possible.some(
      (item) => item.context === "unknown" && couldChangeReach(item, input.ruleId, startedAt),
    )
  ) {
    // The system prompt is the session's own whichever context the unplaced record went to.
    const prompted = [startedAt, latestStart(possible)].every((start) =>
      launchesHolding(past, input.ruleId, start).some((item) =>
        formsIn(item, input.ruleId).includes("full"),
      ),
    );
    return { lastForm: "unknown", heldInFull: prompted ? true : null };
  }
  const launches = launchesHolding(past, input.ruleId, startedAt);
  const held = past.filter((item) =>
    item.trigger === "launch"
      ? launches.includes(item)
      : startedAt !== null && item.at >= startedAt,
  );
  const everyFormKnown = startedAt !== null && held.every((item) => item.ruleForms !== null);
  const full = held.some((item) => formsIn(item, input.ruleId).includes("full"));
  const heldInFull = full ? true : everyFormKnown ? false : null;
  // Without a known start, a delivery that is not the launch's may be the last or already gone.
  if (startedAt === null && held.length < past.length) return { lastForm: "unknown", heldInFull };
  const last = held.findLast(
    (item) => item.ruleForms === null || formsIn(item, input.ruleId).length > 0,
  );
  if (last === undefined)
    return { lastForm: everyFormKnown ? "not_received" : "unknown", heldInFull };
  // Every record of the same answer: the fullest form it carried is the one the session got.
  const forms = held
    .filter((item) => item.turnDigest === last.turnDigest)
    .flatMap((item) => formsIn(item, input.ruleId));
  return {
    lastForm: BY_FULLNESS.findLast((form) => forms.includes(form)) ?? "unknown",
    heldInFull,
  };
}
