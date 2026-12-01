// ADR-0695: the boundary between the sweep, which judges and removes finished conversations, and
// the runner that calls it (`conversation-sweep-runner.ts`), which owns the host lock, the report,
// and attention. The sweep holds no lock and no state of its own.
import type { ConversationKeptReasonV1 } from "@lervo/application-contract";

/**
 * Whether the ADE shows a conversation now. Only a caller that knows the ADE's list may sweep:
 * the resident core, after the ADE's first report, or a caller that knows no ADE runs, which says
 * so with `noConversationShown`. Any other caller only lists, with a dry run.
 */
export type ShownConversations = (workspaceId: string) => Promise<boolean>;

/** For a caller that knows no ADE runs: the host resident while no resident core lives. */
export const noConversationShown: ShownConversations = () => Promise.resolve(false);

/**
 * For a caller that cannot know what the ADE shows, such as `lervo workspace sweep` while a
 * resident core lives: every conversation counts as shown, so the sweep removes nothing.
 */
export const everyConversationShown: ShownConversations = () => Promise.resolve(true);

/** What one sweep may do. */
export interface ConversationSweepInput {
  /** List what a sweep would remove and keep, and change nothing. */
  dryRun: boolean;
  /** Conversations one sweep removes at most; the rest wait for the next sweep. */
  limit: number;
  /** No removal starts after this; the rest wait for the next sweep. */
  deadline: Date;
  now: Date;
  /**
   * Whether the ADE shows the conversation now, by workspace ID; the sweep never removes one it
   * shows. It answers what the ADE reported last, so the sweep asks again under the launch
   * records lock right before it marks a conversation `retiring`, since a sweep lasts minutes.
   */
  isShown: ShownConversations;
  /** The absolute path of `gh`, or null when this host has none; then `judgedBy` is `main_only`. */
  gh: string | null;
  /**
   * The directory, beside the report, where the sweep copies a worktree's workstream file when
   * the project store lacks its snapshot's artifact, one file per removal
   * (`workstreamCopyPath`).
   */
  workstreamCopies: string;
  /**
   * Hands one removal to the runner as it happens, which records it before the next removal
   * starts, so a sweep that dies later still leaves it reported. Never called on a dry run. A
   * rejection means the report could not record it: the sweep stops and removes nothing more.
   */
  onRemoved(removed: RemovedConversation): Promise<void>;
}

/** A copy of a worktree's workstream file, with the hash a restore checks the bytes against. */
export interface WorkstreamCopy {
  /** An absolute path inside the runner's `workstreamCopies` directory. */
  path: string;
  /** `sha256:<hex>` of the file's bytes. */
  contentHash: string;
}

/** A conversation the sweep removed, with what brings its worktree back (D5). */
export interface RemovedConversation {
  workspaceId: string;
  projectId: string;
  title: string;
  repositoryRoot: string;
  /** The worktree's absolute path on this host. */
  path: string;
  /** The branch the worktree had, kept unless the default branch already held it. */
  branch: string;
  /** The worktree's last commit. */
  head: string;
  /** Whether retiring deleted the branch, so only `head` brings the commit back. */
  branchDeleted: boolean;
  /** Bytes the worktree took, measured just before it was removed. */
  bytes: number;
  /**
   * The copy of the worktree's workstream file the sweep made, because the project store lacked
   * its snapshot's artifact; null when the store holds it or the worktree had none.
   */
  workstreamCopy: WorkstreamCopy | null;
}

/** A finished conversation the sweep kept, because removing it could lose something. */
export interface KeptConversation {
  workspaceId: string;
  projectId: string;
  title: string;
  path: string;
  reason: ConversationKeptReasonV1;
  bytes: number;
}

export interface ConversationSweepResult {
  /** How finished was judged: by pull requests, or by the default branch alone without `gh`. */
  judgedBy: "pull_requests" | "main_only";
  /** Why pull requests could not be read although `gh` was found; null when they were. */
  pullRequestFailure: "gh_failed" | null;
  removed: RemovedConversation[];
  kept: KeptConversation[];
  /** What ended the sweep before every finished conversation was handled. */
  stoppedBy: "limit" | "deadline" | null;
  /**
   * The earliest time a conversation that is not finished yet becomes finished by time alone,
   * such as when its quiet period ends, or null when none will (ADR-0602: one known deadline).
   */
  nextCheckAt: string | null;
  /**
   * Conversations idle and recoverable but for an open pull request. A merge on GitHub changes
   * nothing local, so while any waits, the runner looks again within `PULL_REQUEST_RECHECK_MS`.
   */
  waitingOnPullRequests: number;
  /**
   * Finished, recoverable conversations whose only hold is a live session process, by workspace
   * ID, at most `limit`. The resident core passes them to the session host over the core link;
   * the session host stops each session that is not working, starting, or waiting on the owner
   * and has no viewer attached, and retires nothing. The session's recorded end then wakes the
   * next sweep, which removes the conversation. Empty on a dry run.
   */
  stoppable: string[];
}

export interface ConversationSweep {
  /**
   * The version of the rules that decide what is finished and recoverable. It grows whenever a
   * rule keeps more than before, so a resident of an older Lervo never removes what newer rules
   * keep.
   */
  readonly rulesVersion: number;
  sweep(input: ConversationSweepInput): Promise<ConversationSweepResult>;
}
