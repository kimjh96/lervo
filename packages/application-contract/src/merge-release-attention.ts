// ADR-0712: what the attention report shows of agents' merges refused while a CLI release was in
// flight.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * ADR-0712: agent sessions' `gh pr merge` calls that the provider's pre-tool hook refused while a
 * CLI release was in flight, or while its signals could not be read. Nothing merged, and nothing
 * is the owner's to do. One item while the last day holds an attempt.
 */
export interface GhPrMergeReleaseHeldAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "gh_pr_merge_release_held";
  state: "observed";
  /** Refused attempts in the last day. */
  count: number;
  /** Of them, refused because the release signals could not be read. */
  unreadable: number;
  firstAt: string;
  since: string;
  /** The agents whose sessions tried, as their launch records name them; at most eight. */
  agentIds: string[];
  /** Attempts from sessions no launch record names to an agent. */
  unattributed: number;
}
