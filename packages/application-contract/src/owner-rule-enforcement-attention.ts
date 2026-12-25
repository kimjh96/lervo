// ADR-0743, "Rules no point checks are shown to the owner": one item per repository while any
// owner rule in force has no machine point that checks it. It is the owner's to read, never to
// answer: nothing waits on it.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * Owner rules no machine point checks: an enforcement profile of `none` for `no_mechanism`, a
 * `review` point alone, a scope action no point acts on (ADR-0852), or no profile decided for the
 * rule's current text yet. A `permission` or
 * `policy` rule is listed in the daily report only. It clears once every such rule has a point,
 * and stays while the rules cannot be read, since a check that did not run passes nothing.
 */
export interface OwnerRuleUnenforcedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "owner_rule_unenforced";
  state: "observed";
  rules: {
    ruleId: string;
    title: string;
    /** `unreadable`: the store holds the rule, and its text or profile could not be read. */
    reason: "no_profile" | "no_mechanism" | "scope_uncovered" | "review_only" | "unreadable";
    /** Points the rule needs that no check implements yet, such as `ci`. */
    noMechanism: string[];
    /** Actions the rule's scope names that no point acts on, such as `edit`; every one without a profile. */
    uncoveredActions: string[];
  }[];
  /**
   * The error code when the rules and their profiles could not be read at all, so which rules no
   * point checks is unknown; `rules` is then empty. Null when they were read.
   */
  unreadableStore: string | null;
}
