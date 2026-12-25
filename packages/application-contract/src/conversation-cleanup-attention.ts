// ADR-0700: what Lervo tells the owner of the finished conversations it closed, and of those it did
// not. Every item comes from the host-local `conversation-cleanup.json` report. Titles and paths
// are host-local and never leave the host; no item carries message text.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * Conversations of this project Lervo closed since the owner last acknowledged it
 * (`lervo workspace sweep acknowledge`, or expanding or dismissing the ADE's footer line). It
 * never blocks and never waits for the owner: each removal is already reversible, and the report
 * names the `git worktree add` that brings a worktree back for 30 days.
 */
export interface ConversationsCleanedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "conversations_cleaned";
  state: "informational";
  count: number;
  /** At most ten titles, newest first. */
  titles: string[];
  /** The oldest unacknowledged removal. */
  since: string;
  lastRemovedAt: string;
  /**
   * Lervo's own branches it deleted since, once their work landed (ADR-0703), each restorable for
   * 30 days; absent when none was.
   */
  prunedBranches?: number;
  /**
   * Worktrees agents made inside their places that Lervo closed since, once their work landed
   * (ADR-0964), each restorable for 30 days; absent when none was. No conversation closed with them.
   */
  insideWorktrees?: number;
}

/**
 * Why a finished conversation stays open, or its worktree was left. `not_checked`: it could not be
 * told what it holds. `not_removed`: Git, or another step, refused.
 */
export type ConversationKeptReasonV1 =
  | "uncommitted_changes"
  | "hidden_changes"
  | "reflog_only_commits"
  | "operation_in_progress"
  | "worktree_refs"
  | "ignored_files"
  | "in_use"
  | "waits_for_integration"
  | "not_checked"
  | "not_removed";

/**
 * A finished conversation that stays open, or whose worktree was left when it closed, because
 * something in it may be the only copy. At most 16 of this project; it leaves once the conversation
 * closes or has work again, or once the left worktree is gone.
 */
export interface ConversationsUnrecoverableAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "conversations_unrecoverable";
  state: "informational";
  workspaceId: string;
  /** The worktree: an absolute path on this host. */
  path: string;
  title: string;
  /** Whether only the worktree was left: its conversation closed, or its agent left it. */
  closed: boolean;
  reason: ConversationKeptReasonV1;
  /** When it was first kept for this reason. */
  since: string;
}

/** The report cannot be read, so closing is not recorded and none is closed. The owner moves it. */
export interface ConversationCleanupDegradedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "conversation_cleanup_degraded";
  state: "action_required";
  cause: "report_unreadable";
  since: string;
  lastSeenAt: string;
}
