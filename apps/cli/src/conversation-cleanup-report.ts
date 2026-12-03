// ADR-0700: the host-local report of the finished conversations Lervo closed,
// `conversation-cleanup.json` beside `hosted-launches.json`: each closed conversation for 30 days
// with what brings it back, and those kept with the reason. It holds titles, paths, and branches,
// never message text, and no event carries it.
import { access } from "node:fs/promises";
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
  /** The branch it had checked out, or null on a detached `HEAD`. */
  branch: string | null;
  head: string;
  /** The ref that keeps `head` for as long as this. */
  headRef: string;
  /** Refs that keep the commits only the worktree's reflog reached, for as long. */
  commitRefs?: string[];
  /** Where Lervo's own files of the worktree were carried, at their paths in it, for as long. */
  lervoFiles?: string;
}

/**
 * A conversation that was closed, or whose close stopped in between. Each worktree is added before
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
  /** Whether the conversation closed and only this worktree was left. */
  closed: boolean;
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

/** Where Lervo's own files of removed worktrees are kept, one directory per worktree. */
export function closedWorktreeFilesDirectory(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(conversationCleanupReportPath(environment)), "closed-worktrees");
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
  ["undefined", "string"].includes(typeof (value as RemovedWorktree).lervoFiles) &&
  optionalStrings((value as RemovedWorktree).commitRefs);

const isRemoved = (value: unknown) =>
  strings(value, ["workspaceId", "projectId", "title", "removedAt"]) &&
  listOf((value as RemovedEntry).worktrees, isWorktree) &&
  listOf((value as RemovedEntry).restore, (item) => typeof item === "string");

const isKept = (value: unknown) =>
  strings(value, ["workspaceId", "projectId", "title", "path", "since"]) &&
  typeof (value as KeptEntry).closed === "boolean" &&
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
    (value.prunedBranches === undefined || listOf(value.prunedBranches, isPrunedBranch))
    ? (value as unknown as ConversationCleanupReport)
    : null;
}

export async function readConversationCleanupReport(path: string): Promise<ReportReading> {
  const file = await readPrivateJsonFile(path, MAXIMUM_FILE_BYTES);
  if (file.status === "absent") return { status: "absent" };
  const report = file.status === "read" ? parseReport(file.value) : null;
  return report === null ? { status: "unreadable" } : { status: "read", report };
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/**
 * The command that brings a removed worktree back, at its path: on its branch while that holds the
 * commit it had, and else on that commit. Lervo's own files carried out of it come back with it.
 */
export function restoreCommand(worktree: RemovedWorktree): string {
  const git = `git -C ${quote(worktree.repositoryRoot)}`;
  const path = quote(worktree.path);
  const head = quote(worktree.headRef);
  const detached = `${git} worktree add --detach ${path} ${head}`;
  const files =
    worktree.lervoFiles === undefined
      ? ""
      : ` && cp -Rp ${quote(`${worktree.lervoFiles}/.`)} ${quote(`${worktree.path}/`)}`;
  if (worktree.branch === null) return `${detached}${files}`;
  const branch = quote(`refs/heads/${worktree.branch}`);
  return `${git} merge-base --is-ancestor ${head} ${branch} 2>/dev/null && ${git} worktree add ${path} ${quote(worktree.branch)} || ${detached}${files}`;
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

/** Drops what is past its 30 days; `dropped` gets their worktrees, whose refs go with them. */
function current(report: ConversationCleanupReport, now: Date, dropped: RemovedWorktree[]) {
  const cutoff = now.getTime() - REMOVED_RETENTION_MS;
  const stays = report.removed
    .filter((entry) => Date.parse(entry.removedAt) >= cutoff)
    .slice(-MAXIMUM_REMOVED);
  for (const entry of report.removed) if (!stays.includes(entry)) dropped.push(...entry.worktrees);
  return stays;
}

/** Adds a worktree that is about to be removed to its conversation's entry. */
export async function recordClosing(
  path: string,
  closed: Closed,
  worktree: RemovedWorktree,
  now: Date,
): Promise<{ written: "written" | "unreadable"; dropped: RemovedWorktree[] }> {
  const dropped: RemovedWorktree[] = [];
  const written = await update(path, (report) => {
    const stays = current(report, now, dropped);
    const last = stays.at(-1);
    const open = last?.workspaceId === closed.workspaceId ? last : null;
    // A close that stopped after it carried Lervo's files out keeps where they went.
    const { lervoFiles } = open?.worktrees.find((entry) => entry.path === worktree.path) ?? {};
    const worktrees = [
      ...(open?.worktrees.filter((entry) => entry.path !== worktree.path) ?? []),
      worktree.lervoFiles === undefined && lervoFiles !== undefined
        ? { ...worktree, lervoFiles }
        : worktree,
    ];
    const entry = {
      ...closed,
      removedAt: now.toISOString(),
      worktrees,
      restore: worktrees.map(restoreCommand),
    };
    return { ...report, removed: [...stays.filter((item) => item !== open), entry] };
  });
  return { written, dropped };
}

/** Takes a worktree back off the record, because it was not removed. */
export function recordNotClosed(
  path: string,
  workspaceId: string,
  worktree: string,
): Promise<"written" | "unreadable"> {
  return update(path, (report) => ({
    ...report,
    removed: report.removed.flatMap((entry) => {
      if (entry.workspaceId !== workspaceId) return [entry];
      const worktrees = entry.worktrees.filter((item) => item.path !== worktree);
      return worktrees.length === 0
        ? []
        : [{ ...entry, worktrees, restore: worktrees.map(restoreCommand) }];
    }),
  }));
}

/** Records why a conversation stays open, or a worktree was left; the same reason keeps its time. */
export function recordKept(
  path: string,
  kept: Omit<KeptEntry, "since">,
  now: Date,
): Promise<"written" | "unreadable"> {
  return update(path, (report) => {
    const before = report.kept.find(
      (entry) => entry.workspaceId === kept.workspaceId && entry.path === kept.path,
    );
    const since = before?.reason === kept.reason ? before.since : now.toISOString();
    const others = report.kept.filter(
      (entry) =>
        entry !== before &&
        // A conversation stays open for one reason at a time.
        (entry.workspaceId !== kept.workspaceId || entry.closed),
    );
    return { ...report, kept: [...others, { ...kept, since }].slice(-MAXIMUM_KEPT) };
  });
}

/** Forgets why a conversation stays open, which no longer holds. */
export async function forgetOpen(path: string, workspaceId: string): Promise<void> {
  const kept = (entry: KeptEntry) => entry.workspaceId !== workspaceId || entry.closed;
  const reading = await readConversationCleanupReport(path);
  if (reading.status !== "read" || reading.report.kept.every(kept)) return;
  await update(path, (report) => ({ ...report, kept: report.kept.filter(kept) }));
}

/** The report without left worktrees that are gone by now, as whoever reads it sees it. */
export async function presentCleanupReport(path: string): Promise<ReportReading> {
  const reading = await readConversationCleanupReport(path);
  if (reading.status !== "read") return reading;
  const kept: KeptEntry[] = [];
  for (const entry of reading.report.kept) {
    const gone = await access(entry.path).then(
      () => false,
      (error: NodeJS.ErrnoException) => error.code === "ENOENT",
    );
    if (!entry.closed || !gone) kept.push(entry);
  }
  return { status: "read", report: { ...reading.report, kept } };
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

/**
 * Adds a branch about to be deleted; `dropped` gets those past their 30 days, whose refs go with
 * them.
 */
export async function recordPrunedBranch(
  path: string,
  entry: PrunedBranch,
  now: Date,
): Promise<{ written: "written" | "unreadable"; dropped: PrunedBranch[] }> {
  const dropped: PrunedBranch[] = [];
  const cutoff = now.getTime() - REMOVED_RETENTION_MS;
  const written = await update(path, (report) => {
    const before = report.prunedBranches ?? [];
    const stays = before.filter((item) => Date.parse(item.prunedAt) >= cutoff);
    const kept = [...stays, entry].slice(-MAXIMUM_REMOVED);
    dropped.push(...before.filter((item) => !kept.includes(item)));
    return { ...report, prunedBranches: kept };
  });
  return { written, dropped };
}

/** Takes a branch back off the record, because it was not deleted. */
export function forgetPrunedBranch(
  path: string,
  { repositoryRoot, branch, prunedAt }: PrunedBranch,
): Promise<"written" | "unreadable"> {
  return update(path, (report) => ({
    ...report,
    prunedBranches: (report.prunedBranches ?? []).filter(
      (item) =>
        item.repositoryRoot !== repositoryRoot ||
        item.branch !== branch ||
        item.prunedAt !== prunedAt,
    ),
  }));
}
