// ADR-0695: the host-local report of the conversation sweep, `conversation-cleanup.json` beside
// `hosted-launches.json`. It holds the rules version, when the last sweep started and finished,
// each removed conversation for 30 days with what brings it back, the current keep list, and the
// causes that narrow the sweep. It holds titles, paths, branches, and sizes, never message text,
// and no event carries it.
import { rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import type {
  ConversationCleanupDegradedAttentionItemV1,
  ConversationKeptReasonV1,
} from "@lervo/application-contract";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";
import { defaultRepositoryRegistryPath } from "@lervo/repository-registry";

import type { KeptConversation, RemovedConversation } from "./conversation-sweep-contract.js";
import { withPrivateFileLock } from "./private-file-lock.js";

/** How long a removed conversation stays restorable from the report (D5). */
export const REMOVED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** A backstop, far above 30 days of sweeps, so a runaway writer cannot grow the file unbounded. */
const MAXIMUM_REMOVED = 4096;
const MAXIMUM_KEPT = 256;
const MAXIMUM_FILE_BYTES = 8 * 1024 * 1024;

export type CleanupCause = ConversationCleanupDegradedAttentionItemV1["cause"];

export interface RemovedEntry extends RemovedConversation {
  removedAt: string;
  /** The command that brings the worktree back. */
  restore: string;
}

export interface KeptEntry extends KeptConversation {
  /** When a sweep first kept it for this reason. */
  since: string;
}

export interface CleanupNotice {
  since: string;
  lastSeenAt: string;
  detail: string | null;
}

export type SweepCaller = "application_serve" | "knowledge_host_worker" | "cli";

export interface ConversationCleanupReport {
  schemaVersion: 1;
  /** The newest rules version that swept this host; older rules never sweep after it. */
  rulesVersion: number;
  /** When the latest sweep started; later than `lastRunAt` while one runs or after one died. */
  startedAt: string | null;
  /** When the latest sweep finished. */
  lastRunAt: string | null;
  lastRun: {
    caller: SweepCaller;
    judgedBy: "pull_requests" | "main_only";
    removedCount: number;
    keptCount: number;
    bytesFreed: number;
    stoppedBy: "limit" | "deadline" | null;
  } | null;
  nextCheckAt: string | null;
  /** Removals before this the owner has seen. */
  acknowledgedAt: string | null;
  removed: RemovedEntry[];
  kept: KeptEntry[];
  notices: Partial<Record<CleanupCause, CleanupNotice>>;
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

/** The directory beside the report that holds workstream copies, one file per removal. */
export function workstreamCopiesDirectory(reportPath: string): string {
  return resolve(dirname(reportPath), "conversation-cleanup-workstreams");
}

/** Where the sweep copies a removed worktree's workstream file. */
export function workstreamCopyPath(reportPath: string, workspaceId: string): string {
  return resolve(workstreamCopiesDirectory(reportPath), `${workspaceId}.json`);
}

/** Removes the copies of removals that left the report; only files inside the copies directory. */
export async function removeExpiredCopies(
  reportPath: string,
  before: readonly RemovedEntry[],
  after: readonly RemovedEntry[],
): Promise<void> {
  const directory = workstreamCopiesDirectory(reportPath);
  const kept = new Set(after.flatMap((entry) => entry.workstreamCopy?.path ?? []));
  for (const entry of before) {
    const copy = entry.workstreamCopy?.path ?? null;
    if (copy === null || kept.has(copy) || dirname(resolve(copy)) !== directory) continue;
    await rm(copy, { force: true });
  }
}

export function emptyReport(rulesVersion: number): ConversationCleanupReport {
  return {
    schemaVersion: 1,
    rulesVersion,
    startedAt: null,
    lastRunAt: null,
    lastRun: null,
    nextCheckAt: null,
    acknowledgedAt: null,
    removed: [],
    kept: [],
    notices: {},
  };
}

const KEPT_REASONS = new Set<ConversationKeptReasonV1>([
  "uncommitted_changes",
  "unpushed_commits",
  "reflog_only_commits",
  "operation_in_progress",
  "worktree_refs",
  "ignored_files",
  "answer_owed",
]);

const strings = (value: Record<string, unknown>, keys: readonly string[]) =>
  keys.every((key) => typeof value[key] === "string");
const optionalString = (value: unknown) => value === null || typeof value === "string";
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;

function isRemoved(value: unknown): value is RemovedEntry {
  if (!isObject(value)) return false;
  return (
    strings(value, [
      "workspaceId",
      "projectId",
      "title",
      "repositoryRoot",
      "path",
      "branch",
      "head",
      "removedAt",
      "restore",
    ]) &&
    typeof value.branchDeleted === "boolean" &&
    count(value.bytes) &&
    (value.workstreamCopy === null ||
      (isObject(value.workstreamCopy) && strings(value.workstreamCopy, ["path", "contentHash"])))
  );
}

function isKept(value: unknown): value is KeptEntry {
  return (
    isObject(value) &&
    strings(value, ["workspaceId", "projectId", "title", "path", "since"]) &&
    KEPT_REASONS.has(value.reason as ConversationKeptReasonV1) &&
    count(value.bytes)
  );
}

function isNotice(value: unknown): value is CleanupNotice {
  return isObject(value) && strings(value, ["since", "lastSeenAt"]) && optionalString(value.detail);
}

/** The report, or null when any part of it is not what this version writes. */
export function parseReport(value: unknown): ConversationCleanupReport | null {
  if (!isObject(value) || value.schemaVersion !== 1 || !count(value.rulesVersion)) return null;
  const times = ["startedAt", "lastRunAt", "nextCheckAt", "acknowledgedAt"];
  if (!times.every((key) => optionalString(value[key]))) return null;
  if (!Array.isArray(value.removed) || !value.removed.every(isRemoved)) return null;
  if (!Array.isArray(value.kept) || !value.kept.every(isKept)) return null;
  if (!isObject(value.notices) || !Object.values(value.notices).every(isNotice)) return null;
  if (value.lastRun !== null && !isObject(value.lastRun)) return null;
  return value as unknown as ConversationCleanupReport;
}

export async function readConversationCleanupReport(path: string): Promise<ReportReading> {
  const file = await readPrivateJsonFile(path, MAXIMUM_FILE_BYTES);
  if (file.status === "absent") return { status: "absent" };
  const report = file.status === "read" ? parseReport(file.value) : null;
  return report === null ? { status: "unreadable" } : { status: "read", report };
}

/** Drops removals past their 30 days, then the oldest past the backstop. */
export function retainRemoved(removed: readonly RemovedEntry[], now: Date): RemovedEntry[] {
  const cutoff = now.getTime() - REMOVED_RETENTION_MS;
  return removed
    .filter((entry) => Date.parse(entry.removedAt) >= cutoff)
    .sort((a, b) => a.removedAt.localeCompare(b.removedAt))
    .slice(-MAXIMUM_REMOVED);
}

/** The new keep list, each entry keeping the time it was first kept for the same reason. */
export function nextKept(
  previous: readonly KeptEntry[],
  kept: readonly KeptConversation[],
  now: Date,
): KeptEntry[] {
  const since = new Map(previous.map((entry) => [`${entry.workspaceId}\0${entry.reason}`, entry]));
  return kept.slice(0, MAXIMUM_KEPT).map((entry) => ({
    ...entry,
    since: since.get(`${entry.workspaceId}\0${entry.reason}`)?.since ?? now.toISOString(),
  }));
}

/**
 * The command that brings a removed worktree back, at its path, on its branch or last commit,
 * then puts the workstream copy back in its place when the sweep made one.
 */
export function restoreCommand(entry: RemovedConversation): string {
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const target = entry.branchDeleted
    ? `--detach ${quote(entry.path)} ${quote(entry.head)}`
    : `${quote(entry.path)} ${quote(entry.branch)}`;
  const worktree = `git -C ${quote(entry.repositoryRoot)} worktree add ${target}`;
  if (entry.workstreamCopy === null) return worktree;
  const state = `${entry.path}/.lervo/state/workstreams`;
  return `${worktree} && mkdir -p ${quote(state)} && cp ${quote(entry.workstreamCopy.path)} ${quote(`${state}/current.json`)}`;
}

/**
 * Rewrites the report under its file lock. A report that cannot be read is never written over:
 * the change is dropped and the caller is told.
 */
export async function updateConversationCleanupReport(
  path: string,
  rulesVersion: number,
  change: (report: ConversationCleanupReport) => ConversationCleanupReport,
): Promise<"written" | "unreadable"> {
  return withPrivateFileLock(path, async () => {
    const reading = await readConversationCleanupReport(path);
    if (reading.status === "unreadable") return "unreadable";
    const current = reading.status === "read" ? reading.report : emptyReport(rulesVersion);
    await writePrivateJsonFile(path, change(current));
    return "written";
  });
}

/**
 * Marks every removal so far, and an interrupted sweep, seen by the owner: those items clear until
 * the next removal or interruption.
 */
export async function acknowledgeConversationCleanup(
  path: string,
  now: Date = new Date(),
): Promise<"acknowledged" | "absent" | "unreadable"> {
  return withPrivateFileLock(path, async () => {
    const reading = await readConversationCleanupReport(path);
    if (reading.status !== "read") return reading.status;
    const { sweep_interrupted: _seen, ...notices } = reading.report.notices;
    await writePrivateJsonFile(path, {
      ...reading.report,
      acknowledgedAt: now.toISOString(),
      notices,
    });
    return "acknowledged";
  });
}
