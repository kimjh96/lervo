// ADR-0695: what the host's conversation sweep tells the owner after the fact. Every item comes
// from the host-local `conversation-cleanup.json` report. Titles and paths are host-local and
// never leave the host; no item carries message text.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * Conversations of this project the sweep removed since the owner last acknowledged the cleanup
 * (`lervo workspace sweep acknowledge`, or expanding or dismissing the ADE's footer line). It
 * never blocks and never waits for the owner: each removal is already reversible, and the report
 * names the `git worktree add` that brings a worktree back for 30 days.
 */
export interface ConversationsCleanedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "conversations_cleaned";
  state: "informational";
  count: number;
  /** Bytes freed, each worktree measured just before it was removed. */
  bytesFreed: number;
  /** At most ten titles, newest first. */
  titles: string[];
  /** The oldest unacknowledged removal. */
  since: string;
  lastRemovedAt: string;
}

/** Why the sweep kept a finished conversation (ADR-0695, "What it keeps and lists"). */
export type ConversationKeptReasonV1 =
  | "uncommitted_changes"
  | "unpushed_commits"
  | "stash"
  | "ignored_files"
  | "workstream_unrecorded"
  | "unfinished_git_operation"
  | "worktree_refs"
  | "answer_owed";

/**
 * A finished conversation the sweep did not remove, because removing it could lose something
 * nothing else holds. Lervo never removes it; the owner may. One item per conversation of this
 * project, at most 16.
 */
export interface ConversationsUnrecoverableAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "conversations_unrecoverable";
  state: "informational";
  workspaceId: string;
  /** The worktree: an absolute path on this host. */
  path: string;
  title: string;
  reason: ConversationKeptReasonV1;
  bytes: number;
  /** When a sweep first kept it for this reason. */
  since: string;
}

/**
 * A condition that narrows or stops the host's sweep. Each cause is one standing item while it
 * holds, never one per sweep:
 * - `gh_missing`, `gh_failed`: no usable `gh`, so conversations are judged by the default branch
 *   alone (`main_only`), which removes less, never more. `gh_missing` is a credential notice.
 * - `sweep_failed`: the last sweep threw before it finished; the next one retries.
 * - `sweep_interrupted`: a sweep started and never finished, such as when its process ended.
 * - `older_rules`: a resident of an older Lervo found the report written by newer rules, so it
 *   swept nothing; it clears once that resident restarts on the installed version.
 * - `report_unreadable`: the report cannot be read, so no sweep runs, since the rules version it
 *   records is unknown. Lervo never writes over it; the owner removes it.
 */
export interface ConversationCleanupDegradedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "conversation_cleanup_degraded";
  /** `action_required` only for `report_unreadable`, `credentials_missing` only for `gh_missing`. */
  state: "credentials_missing" | "lervo_debt" | "action_required";
  cause:
    | "gh_missing"
    | "gh_failed"
    | "sweep_failed"
    | "sweep_interrupted"
    | "older_rules"
    | "report_unreadable";
  /** A closed code naming the failure, never a path, URL, or message. */
  detail: string | null;
  since: string;
  lastSeenAt: string;
}
