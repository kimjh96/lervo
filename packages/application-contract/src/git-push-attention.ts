// What the attention report shows of agents' pushes: those that told Git to run no hook (ADR-0704),
// and pushed heads whose check against the remote has not finished (ADR-0795).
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

/**
 * ADR-0795: pushed heads whose turn's end could not get Git's answer to whether they reached their
 * remote, in checkouts where no later end has had it yet. Each end kept none of them and asks Git
 * again, so nothing is lost; the item says the check has not finished. One item per repository.
 */
export interface PushedHeadsUnansweredAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "pushed_heads_unanswered";
  state: "observed";
  /** Checkouts whose latest end could not get an answer. */
  checkouts: number;
  /** Heads those ends could not check, counted per checkout. */
  heads: number;
  /** The first unanswered end of the checkout waiting longest. */
  firstAt: string;
  /** The latest unanswered end. */
  since: string;
}
