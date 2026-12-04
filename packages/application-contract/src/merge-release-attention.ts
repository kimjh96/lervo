// ADR-0712: what the attention report shows of agents' merges refused between a CLI release
// merge and its tag.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * ADR-0712: agent sessions' `gh pr merge` calls that the provider's pre-tool hook refused between a
 * CLI release merge and its tag, or while Git could not tell. Nothing merged, and nothing is the
 * owner's to do. One item while the last day holds an attempt.
 */
export interface GhPrMergeReleaseHeldAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "gh_pr_merge_release_held";
  state: "observed";
  /** Refused attempts in the last day. */
  count: number;
  /** Of them, refused because Git could not read the signal. */
  unreadable: number;
  firstAt: string;
  since: string;
  /** The agents whose sessions tried, as their launch records name them; at most eight. */
  agentIds: string[];
  /** Attempts from sessions no launch record names to an agent. */
  unattributed: number;
}
