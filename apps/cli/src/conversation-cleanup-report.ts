// ADR-0700: the host-local report of the finished conversations Lervo closed,
// `conversation-cleanup.json` beside `hosted-launches.json`: each closed conversation for 30 days
// with what brings it back, and those kept with the reason. It holds titles, paths, and branches,
// never message text, and no event carries it.
import { dirname, resolve } from "node:path";

import type { ConversationKeptReasonV1 } from "@lervo/application-contract";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";
import { defaultRepositoryRegistryPath } from "@lervo/repository-registry";

import { withPrivateFileLock } from "./private-file-lock.js";

/** How long a closed conversation stays restorable from the report. */
export const REMOVED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** Backstops, so a runaway writer cannot grow the file unbounded. */
const MAXIMUM_REMOVED = 1024;
const MAXIMUM_KEPT = 256;
const MAXIMUM_FILE_BYTES = 8 * 1024 * 1024;

interface Closed {
  workspaceId: string;
  projectId: string;
  title: string;
}

/** One worktree of a closed conversation, with what brings it back. */
export interface RemovedWorktree {
  repositoryRoot: string;
  /** The worktree's absolute path on this host. */
  path: string;
  /** What it had checked out: its branch, unless that was deleted, else its commit. */
  branch: string | null;
  head: string;
}

export interface RemovedEntry extends Closed {
  removedAt: string;
  worktrees: RemovedWorktree[];
  /** The commands that bring the worktrees back. */
  restore: string[];
}

export interface KeptEntry extends Closed {
  path: string;
  reason: ConversationKeptReasonV1;
  /** When it was first kept for this reason. */
  since: string;
}

export interface ConversationCleanupReport {
  schemaVersion: 1;
  /** Removals before this the owner has seen. */
  acknowledgedAt: string | null;
  removed: RemovedEntry[];
  kept: KeptEntry[];
}

export type ReportReading =
  | { status: "read"; report: ConversationCleanupReport }
  | { status: "absent" }
  | { status: "unreadable" };

export function conversationCleanupReportPath(
  environment: NodeJS.ProcessEnv = process.env,
): string {
  return resolve(dirname(defaultRepositoryRegistryPath(environment)), "conversation-cleanup.json");
}

export function emptyReport(): ConversationCleanupReport {
  return { schemaVersion: 1, acknowledgedAt: null, removed: [], kept: [] };
}

const KEPT_REASONS: ReadonlySet<unknown> = new Set<ConversationKeptReasonV1>([
  "uncommitted_changes",
  "reflog_only_commits",
  "operation_in_progress",
  "worktree_refs",
  "ignored_files",
  "not_checked",
]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown, keys: readonly string[]) =>
  isObject(value) && keys.every((key) => typeof value[key] === "string");
const listOf = (value: unknown, holds: (item: unknown) => boolean) =>
  Array.isArray(value) && value.every(holds);
const optionalString = (value: unknown) => value === null || typeof value === "string";

const isWorktree = (value: unknown) =>
  strings(value, ["repositoryRoot", "path", "head"]) &&
  optionalString((value as RemovedWorktree).branch);

const isRemoved = (value: unknown) =>
  strings(value, ["workspaceId", "projectId", "title", "removedAt"]) &&
  listOf((value as RemovedEntry).worktrees, isWorktree) &&
  listOf((value as RemovedEntry).restore, (item) => typeof item === "string");

const isKept = (value: unknown) =>
  strings(value, ["workspaceId", "projectId", "title", "path", "since"]) &&
  KEPT_REASONS.has((value as KeptEntry).reason);

/** The report, or null when any part of it is not what this version writes. */
export function parseReport(value: unknown): ConversationCleanupReport | null {
  return isObject(value) &&
    value.schemaVersion === 1 &&
    optionalString(value.acknowledgedAt) &&
    listOf(value.removed, isRemoved) &&
    listOf(value.kept, isKept)
    ? (value as unknown as ConversationCleanupReport)
    : null;
}

export async function readConversationCleanupReport(path: string): Promise<ReportReading> {
  const file = await readPrivateJsonFile(path, MAXIMUM_FILE_BYTES);
  if (file.status === "absent") return { status: "absent" };
  const report = file.status === "read" ? parseReport(file.value) : null;
  return report === null ? { status: "unreadable" } : { status: "read", report };
}

/** The command that brings a removed worktree back, at its path, on its branch or last commit. */
export function restoreCommand(worktree: RemovedWorktree): string {
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const target =
    worktree.branch === null
      ? `--detach ${quote(worktree.path)} ${quote(worktree.head)}`
      : `${quote(worktree.path)} ${quote(worktree.branch)}`;
  return `git -C ${quote(worktree.repositoryRoot)} worktree add ${target}`;
}

/** Rewrites the report under its file lock. One that cannot be read is never written over. */
async function update(
  path: string,
  change: (report: ConversationCleanupReport) => ConversationCleanupReport,
): Promise<"written" | "unreadable"> {
  return withPrivateFileLock(path, async () => {
    const reading = await readConversationCleanupReport(path);
    if (reading.status === "unreadable") return "unreadable";
    await writePrivateJsonFile(
      path,
      change(reading.status === "read" ? reading.report : emptyReport()),
    );
    return "written";
  });
}

/** Records a conversation that was closed. */
export function recordClosed(
  path: string,
  closed: Closed & { worktrees: RemovedWorktree[] },
  now: Date,
): Promise<"written" | "unreadable"> {
  const cutoff = now.getTime() - REMOVED_RETENTION_MS;
  return update(path, (report) => ({
    ...report,
    kept: report.kept.filter((entry) => entry.workspaceId !== closed.workspaceId),
    removed: [
      ...report.removed.filter((entry) => Date.parse(entry.removedAt) >= cutoff),
      {
        ...closed,
        removedAt: now.toISOString(),
        restore: closed.worktrees.map(restoreCommand),
      },
    ].slice(-MAXIMUM_REMOVED),
  }));
}

/** Records why a finished conversation was kept; the time of the same reason stays. */
export function recordKept(
  path: string,
  kept: Omit<KeptEntry, "since">,
  now: Date,
): Promise<"written" | "unreadable"> {
  return update(path, (report) => {
    const before = report.kept.find((entry) => entry.workspaceId === kept.workspaceId);
    const since = before?.reason === kept.reason ? before.since : now.toISOString();
    return {
      ...report,
      kept: [
        ...report.kept.filter((entry) => entry.workspaceId !== kept.workspaceId),
        { ...kept, since },
      ].slice(-MAXIMUM_KEPT),
    };
  });
}

/** Forgets a kept conversation that is gone, or that has work again. */
export async function forgetKept(path: string, workspaceId: string): Promise<void> {
  const reading = await readConversationCleanupReport(path);
  if (reading.status !== "read") return;
  if (!reading.report.kept.some((entry) => entry.workspaceId === workspaceId)) return;
  await update(path, (report) => ({
    ...report,
    kept: report.kept.filter((entry) => entry.workspaceId !== workspaceId),
  }));
}

/** Marks every removal so far seen by the owner. */
export async function acknowledgeConversationCleanup(
  path: string,
  now: Date = new Date(),
): Promise<"acknowledged" | "absent" | "unreadable"> {
  const reading = await readConversationCleanupReport(path);
  if (reading.status !== "read") return reading.status;
  const written = await update(path, (report) => ({
    ...report,
    acknowledgedAt: now.toISOString(),
  }));
  return written === "written" ? "acknowledged" : "unreadable";
}
