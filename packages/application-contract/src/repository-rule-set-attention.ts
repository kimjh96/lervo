// ADR-0719: what the attention report shows when hooks did not find the built set of the owner
// rules that apply to every action as they needed it.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * ADR-0719: hooks that found the built set of the rules for every action missing, unreadable,
 * stale, or unchecked in the last day. Each rebuilt the whole set in process and delivered it, or
 * delivered the set it found and said it was unchecked, or said in the session that it delivered
 * none. Nothing is the owner's to do; the item keeps each miss visible instead of a silent pass.
 */
export interface RepositoryRuleSetMissedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "repository_rule_set_missed";
  state: "observed";
  /** Misses in the last day. */
  count: number;
  firstAt: string;
  since: string;
  /** Misses by reason: `missing`, `invalid`, `stale`, `unchecked`, or `unbuildable`. */
  reasons: Record<string, number>;
}
