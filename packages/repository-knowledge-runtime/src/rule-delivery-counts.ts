// ADR-0853: how many deliveries answered each kind of call, and what they carried. The denominator
// is the recorded deliveries: a tool call whose answer carried nothing new has no record.
import type { KnowledgeCallKind } from "@lervo/schemas";

import type { RuleDelivery } from "./rule-delivery-reads.js";

/**
 * What a delivery's calls do, by the most that any of them does. `possible_write` is a command
 * Lervo could not read as a write or a read (ADR-0860): rules it selects are outside what the
 * call is known to do. `unknown` is a record that does not say, or a call Lervo could not classify.
 */
export const RULE_DELIVERY_CALLS = [
  "action",
  "write",
  "possible_write",
  "read",
  "unknown",
] as const;
export type RuleDeliveryCall = (typeof RULE_DELIVERY_CALLS)[number];

export interface RuleDeliveryCount {
  /** Recorded deliveries at calls of this kind. */
  deliveries: number;
  /** Of them, those whose call selected at least one rule. */
  withRules: number;
  /** Of them, those that refused the call until its rules were read. */
  denied: number;
  /** Rules their calls selected that arrived whole. */
  wholeRules: number;
}

export type RuleDeliveryCounts = Record<RuleDeliveryCall, RuleDeliveryCount>;

function deliveryCall(kinds: readonly KnowledgeCallKind[] | null): RuleDeliveryCall {
  if (kinds === null || kinds.length === 0) return "unknown";
  const plain: readonly KnowledgeCallKind[] = ["read", "write", "possible_write", "unknown"];
  if (kinds.some((kind) => !plain.includes(kind))) return "action";
  return (["write", "possible_write", "unknown", "read"] as const).find((kind) =>
    kinds.includes(kind),
  )!;
}

/** The counts of the deliveries that answered a tool call. */
export function ruleDeliveryCounts(deliveries: readonly RuleDelivery[]): RuleDeliveryCounts {
  const none = (): RuleDeliveryCount => ({ deliveries: 0, withRules: 0, denied: 0, wholeRules: 0 });
  const counts: RuleDeliveryCounts = {
    action: none(),
    write: none(),
    possible_write: none(),
    read: none(),
    unknown: none(),
  };
  for (const item of deliveries) {
    if (item.trigger !== "tool_call" && item.trigger !== "gate") continue;
    const count = counts[deliveryCall(item.callKinds)];
    count.deliveries += 1;
    if (item.selectedRules > 0) count.withRules += 1;
    if (item.decision === "deny") count.denied += 1;
    count.wholeRules += item.loadedRuleIds.length;
  }
  return counts;
}
