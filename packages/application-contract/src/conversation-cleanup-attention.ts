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
}

/**
 * Why a finished conversation was not closed. `not_checked`: it could not be told what it holds.
 * `not_removed`: Git, or another step, refused.
 */
export type ConversationKeptReasonV1 =
  | "uncommitted_changes"
  | "reflog_only_commits"
  | "operation_in_progress"
  | "worktree_refs"
  | "ignored_files"
  | "in_use"
  | "waits_for_integration"
  | "not_checked"
  | "not_removed";

/**
 * A finished conversation Lervo did not close, because removing its worktree could lose something
 * nothing else holds, or that could not be checked. One item per conversation of this project, at
 * most 16; it leaves once the conversation is closed.
 */
export interface ConversationsUnrecoverableAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "conversations_unrecoverable";
  state: "informational";
  workspaceId: string;
  /** The worktree: an absolute path on this host. */
  path: string;
  title: string;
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
