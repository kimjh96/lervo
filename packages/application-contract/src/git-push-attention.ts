// ADR-0704: what the attention report shows of agents' pushes that told Git to run no hook.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * ADR-0704: agent sessions' `git push` calls that told Git to run no hook, such as with
 * `--no-verify`. The provider's pre-tool hook refused each one, so nothing left the host
 * unchecked, and nothing is the owner's to do. One item while the last day holds an attempt.
 */
export interface GitPushVerifySkippedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "git_push_verify_skipped";
  state: "observed";
  /** Refused attempts in the last day. */
  count: number;
  firstAt: string;
  since: string;
  /** The agents whose sessions tried, as their launch records name them; at most eight. */
  agentIds: string[];
  /** Attempts from sessions no launch record names to an agent. */
  unattributed: number;
}
