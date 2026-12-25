// What the report of closed conversations holds (ADR-0700), and whether what was read is one. How it
// changes, and where it is, is `conversation-cleanup-report.ts`.
import type { ConversationKeptReasonV1 } from "@lervo/application-contract";

export interface Closed {
  workspaceId: string;
  projectId: string;
  title: string;
  /**
   * What closed are worktrees agents made inside this conversation's place, while the place and the
   * conversation stay (ADR-0964).
   */
  insidePlace?: true;
}

/** One worktree of a closed conversation, with what brings it back. */
export interface RemovedWorktree {
  repositoryRoot: string;
  /** The worktree's absolute path on this host. */
  path: string;
  /** The branch it had checked out, or null on a detached `HEAD`. */
  branch: string | null;
  head: string;
  /** The ref that keeps `head` for as long as this. */
  headRef: string;
  /** When Git made it, which tells it from one made at the same path later (ADR-0964). */
  madeAt?: string;
  /** Refs that keep the commits only the worktree's reflog reached, for as long. */
  commitRefs?: string[];
  /** Where the files carried out of the worktree are, at their paths in it, for as long. */
  lervoFiles?: string;
  /** Where earlier closes of the same worktree left files they carried, oldest first. */
  earlierFiles?: string[];
}

/** Files a close carried out of a worktree that stays, and could not put back. */
export interface LeftFiles {
  workspaceId: string;
  /** The worktree's absolute path on this host. */
  path: string;
  /** Where they are, at their paths in the worktree, oldest first. */
  directories: string[];
  since: string;
}

/**
 * A conversation that was closed, or whose close stopped in between, or worktrees closed inside the
 * place of one that stays. Each worktree is added before
 * it is removed, so a close that dies at any point leaves what brings every removed one back.
 */
export interface RemovedEntry extends Closed {
  removedAt: string;
  worktrees: RemovedWorktree[];
  /** The commands that bring the worktrees back. */
  restore: string[];
}

export interface KeptEntry extends Closed {
  path: string;
  /** Whether only this worktree was left: its conversation closed, or its agent left it. */
  closed: boolean;
  /** Its agent left it, and no conversation closed (ADR-0869). */
  agentLeft?: true;
  reason: ConversationKeptReasonV1;
  /** When it was first kept for this reason. */
  since: string;
}

/** A branch Lervo made that it deleted once its work landed, with what brings it back (ADR-0703). */
export interface PrunedBranch {
  repositoryRoot: string;
  projectId: string;
  branch: string;
  commit: string;
  /** The ref that keeps `commit` for as long as this. */
  ref: string;
  prunedAt: string;
  /** The command that brings the branch back. */
  restore: string;
}

export interface ConversationCleanupReport {
  schemaVersion: 1;
  /** Removals before this the owner has seen. */
  acknowledgedAt: string | null;
  removed: RemovedEntry[];
  kept: KeptEntry[];
  /** Lervo's branches it deleted, for 30 days; absent before any was. */
  prunedBranches?: PrunedBranch[];
  /** Never past its days: the worktree's next close takes it over. Absent before there was any. */
  leftFiles?: LeftFiles[];
}

export function emptyReport(): ConversationCleanupReport {
  return { schemaVersion: 1, acknowledgedAt: null, removed: [], kept: [] };
}

const KEPT_REASONS: ReadonlySet<unknown> = new Set<ConversationKeptReasonV1>([
  "uncommitted_changes",
  "hidden_changes",
  "reflog_only_commits",
  "operation_in_progress",
  "worktree_refs",
  "ignored_files",
  "in_use",
  "waits_for_integration",
  "not_checked",
  "not_removed",
]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown, keys: readonly string[]) =>
  isObject(value) && keys.every((key) => typeof value[key] === "string");
const listOf = (value: unknown, holds: (item: unknown) => boolean) =>
  Array.isArray(value) && value.every(holds);
const optionalString = (value: unknown) => value === null || typeof value === "string";
const optionalStrings = (value: unknown) =>
  value === undefined || listOf(value, (item) => typeof item === "string");

const isWorktree = (value: unknown) =>
  strings(value, ["repositoryRoot", "path", "head", "headRef"]) &&
  optionalString((value as RemovedWorktree).branch) &&
  ["undefined", "string"].includes(typeof (value as RemovedWorktree).madeAt) &&
  ["undefined", "string"].includes(typeof (value as RemovedWorktree).lervoFiles) &&
  optionalStrings((value as RemovedWorktree).commitRefs) &&
  optionalStrings((value as RemovedWorktree).earlierFiles);

const isLeftFiles = (value: unknown) =>
  strings(value, ["workspaceId", "path", "since"]) &&
  listOf((value as LeftFiles).directories, (item) => typeof item === "string");

const isRemoved = (value: unknown) =>
  strings(value, ["workspaceId", "projectId", "title", "removedAt"]) &&
  [undefined, true].includes((value as RemovedEntry).insidePlace) &&
  listOf((value as RemovedEntry).worktrees, isWorktree) &&
  listOf((value as RemovedEntry).restore, (item) => typeof item === "string");

const isKept = (value: unknown) =>
  strings(value, ["workspaceId", "projectId", "title", "path", "since"]) &&
  typeof (value as KeptEntry).closed === "boolean" &&
  [undefined, true].includes((value as KeptEntry).agentLeft) &&
  KEPT_REASONS.has((value as KeptEntry).reason);

const isPrunedBranch = (value: unknown) =>
  strings(value, ["repositoryRoot", "projectId", "branch", "commit", "ref", "prunedAt", "restore"]);

/** The report, or null when any part of it is not what this version writes. */
export function parseReport(value: unknown): ConversationCleanupReport | null {
  return isObject(value) &&
    value.schemaVersion === 1 &&
    optionalString(value.acknowledgedAt) &&
    listOf(value.removed, isRemoved) &&
    listOf(value.kept, isKept) &&
    (value.prunedBranches === undefined || listOf(value.prunedBranches, isPrunedBranch)) &&
    (value.leftFiles === undefined || listOf(value.leftFiles, isLeftFiles))
    ? (value as unknown as ConversationCleanupReport)
    : null;
}
