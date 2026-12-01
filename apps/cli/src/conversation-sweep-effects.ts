// What the sweep of ADR-0695 reads and changes, and what it answers, kept apart from its loop so
// the loop and its tests share one description of the effects. The shapes match the runner's
// contract (`ConversationSweepInput` and `ConversationSweepResult`), so the runner maps nothing.
import type { KeepReason } from "./conversation-sweep-rules.js";
import type { WorktreeFacts } from "./conversation-sweep-worktree.js";

/** A conversation on this host the sweep may judge: its lead's record and its worktree. */
export interface SweepCandidate {
  workspaceId: string;
  projectId: string;
  title: string;
  repositoryRoot: string;
  /** The branch its record names. */
  branch: string;
  /** Its worktree's path, or null when the worktree is gone. */
  worktree: string | null;
  ownerTopLevel: boolean;
  doneAt: string | null;
}

/** What the core knows of a conversation's use, apart from Git. */
export interface SweepActivity {
  lastTurnEndedAt: string | null;
  sessionRunning: boolean;
  routed: boolean;
  answerOwedSince: string | null;
}

/** A copy of a worktree's workstream file, with the hash a restore checks the bytes against. */
export interface WorkstreamCopy {
  path: string;
  contentHash: string;
}

/** What a `retiring` mark carries, so a join restores from the mark alone. */
export interface RetiringMark {
  path: string;
  branch: string;
  head: string;
  workstreamCopy: WorkstreamCopy | null;
}

/** A `retiring` mark a sweep that died left behind, with the conversation it marks. */
export interface StaleMark {
  candidate: SweepCandidate;
  mark: RetiringMark;
}

/** How much of a marked worktree is left. */
export type WorktreeState = "gone" | "partial" | "whole";

/** The pull request states of a repository's head branches, or why `gh` could not tell. */
export type PullRequestStates =
  { states: ReadonlyMap<string, readonly string[]> } | { failure: "gh_missing" | "gh_failed" };

export interface SweepEffects {
  /** Every conversation on this host but those marked `retiring` or `retired`. */
  candidates(): Promise<SweepCandidate[]>;
  /** One `gh pr list` per repository. */
  pullRequests(repositoryRoot: string): Promise<PullRequestStates>;
  activity(candidate: SweepCandidate): Promise<SweepActivity>;
  worktreeFacts(candidate: SweepCandidate, worktree: string): Promise<WorktreeFacts>;
  locked(candidate: SweepCandidate, worktree: string): Promise<boolean>;
  /** Bytes of a worktree about to go, measured now. */
  bytes(worktree: string): Promise<number>;
  /**
   * Bytes of a worktree the sweep keeps. It may answer an earlier measurement of the same
   * worktree at the same `head`, so a sweep does not measure every kept worktree again.
   */
  keptBytes(candidate: SweepCandidate, head: string): Promise<number>;
  /** Copies the worktree's workstream file when the project store lacks its artifact. */
  keepWorkstream(candidate: SweepCandidate, worktree: string): Promise<WorkstreamCopy | null>;
  /** Deletes a copy the sweep made for a removal that did not happen. */
  dropWorkstreamCopy(copy: WorkstreamCopy): Promise<void>;
  /**
   * Under the launch records lock: checks again that no launch was prepared since `since` and
   * that `free` still holds, and marks the conversation `retiring` with `mark`. False when a
   * check fails or the conversation is the owner's own retire or already marked.
   */
  markRetiring(
    candidate: SweepCandidate,
    mark: RetiringMark,
    since: Date,
    free: () => Promise<boolean>,
  ): Promise<boolean>;
  /** Retires the conversation as `lervo workspace retire` would; answers whether its branch went. */
  remove(candidate: SweepCandidate): Promise<{ branchDeleted: boolean }>;
  markRetired(candidate: SweepCandidate): Promise<void>;
  /** Clears a `retiring` mark, never a `retired` one. */
  clearRetiring(candidate: SweepCandidate): Promise<void>;
  /** The `retiring` marks a sweep that died left behind. */
  staleRetiring(): Promise<StaleMark[]>;
  worktreeState(path: string): Promise<WorktreeState>;
}

export interface RemovedConversation {
  workspaceId: string;
  projectId: string;
  title: string;
  repositoryRoot: string;
  path: string;
  branch: string;
  head: string;
  branchDeleted: boolean;
  bytes: number;
  workstreamCopy: WorkstreamCopy | null;
}

export interface KeptConversation {
  workspaceId: string;
  projectId: string;
  title: string;
  path: string;
  reason: KeepReason;
  bytes: number;
}

/**
 * A conversation the sweep could not judge or remove: a worktree Git could not read
 * (`worktree_unreadable`), or a removal that failed, such as `workspace_in_use`. The conversation
 * keeps its worktree, or its `retiring` mark when the worktree is half gone, and the next sweep
 * handles it again.
 */
export interface FailedRemoval {
  workspaceId: string;
  path: string;
  code: string;
}

export interface SweepOptions {
  dryRun: boolean;
  limit: number;
  deadline: Date;
  now: Date;
  /**
   * Whether the ADE shows the conversation now. It is asked when the conversation is judged and
   * again under the lock right before it is marked `retiring`. A caller that cannot know answers
   * true, so nothing is removed.
   */
  isShown: (workspaceId: string) => Promise<boolean>;
  /** Called after each removal, before the next starts; a rejection stops the sweep. */
  onRemoved?: (removed: RemovedConversation) => Promise<void>;
  /** The clock the deadline is read against; the runner's own by default. */
  clock?: () => number;
}

export interface SweepOutcome {
  judgedBy: "pull_requests" | "main_only";
  /** Why pull requests could not be read although `gh` was found; null when they were. */
  pullRequestFailure: "gh_failed" | null;
  removed: RemovedConversation[];
  kept: KeptConversation[];
  failed: FailedRemoval[];
  stoppedBy: "limit" | "deadline" | null;
  nextCheckAt: string | null;
  /** Conversations only a resting session holds; empty on a dry run, at most `limit`. */
  stoppable: string[];
  /** Conversations that wait on a pull request or the default branch, which only GitHub moves. */
  waitingOnPullRequests: number;
}
