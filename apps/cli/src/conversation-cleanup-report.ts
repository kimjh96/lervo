// ADR-0700: the host-local report of the finished conversations Lervo closed,
// `conversation-cleanup.json` beside `hosted-launches.json`: each closed conversation for 30 days
// with what brings it back, and those kept with the reason. It holds titles, paths, and branches,
// never message text, and no event carries it.
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";
import { defaultRepositoryRegistryPath } from "@lervo/repository-registry";

import {
  type Closed,
  type ConversationCleanupReport,
  emptyReport,
  type KeptEntry,
  type LeftFiles,
  parseReport,
  type PrunedBranch,
  type RemovedEntry,
  type RemovedWorktree,
} from "./conversation-cleanup-report-shape.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import { stands, worktreeMadeAt } from "./worktree-standing.js";

export type {
  ConversationCleanupReport,
  KeptEntry,
  PrunedBranch,
  RemovedEntry,
  RemovedWorktree,
} from "./conversation-cleanup-report-shape.js";

/** How long a closed conversation stays restorable from the report. */
export const REMOVED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** Backstops, so a runaway writer cannot grow the file unbounded. */
const MAXIMUM_REMOVED = 1024;
const MAXIMUM_KEPT = 256;
const MAXIMUM_FILE_BYTES = 8 * 1024 * 1024;

export type ReportReading =
  | { status: "read"; report: ConversationCleanupReport }
  | { status: "absent" }
  | { status: "unreadable" };

export function conversationCleanupReportPath(
  environment: NodeJS.ProcessEnv = process.env,
): string {
  return resolve(dirname(defaultRepositoryRegistryPath(environment)), "conversation-cleanup.json");
}

/** Where the files carried out of removed worktrees are kept, one directory per close of one. */
export function closedWorktreeFilesDirectory(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(conversationCleanupReportPath(environment)), "closed-worktrees");
}

/** Whether the directory is where a close puts files: `<files>/<workspace>/<worktree>-<close>`. */
export function isCarriedDirectory(files: string, directory: string): boolean {
  const parts = relative(files, directory).split(sep);
  return (
    isAbsolute(directory) &&
    parts.length === 2 &&
    parts.every((part) => part !== "" && part !== "." && part !== "..")
  );
}

export async function readConversationCleanupReport(path: string): Promise<ReportReading> {
  const file = await readPrivateJsonFile(path, MAXIMUM_FILE_BYTES);
  if (file.status === "absent") return { status: "absent" };
  const report = file.status === "read" ? parseReport(file.value) : null;
  return report === null ? { status: "unreadable" } : { status: "read", report };
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/** Every directory that holds files carried out of the worktree, oldest first. */
export const carriedDirectories = ({ earlierFiles = [], lervoFiles }: RemovedWorktree) =>
  lervoFiles === undefined ? earlierFiles : [...earlierFiles, lervoFiles];

/**
 * The command that brings a removed worktree back, at its path: on its branch while that holds the
 * commit it had, and else on that commit. The files carried out of it come back with it, the latest
 * over what an earlier close left. A close that died while Git removed the worktree can leave it
 * listed with its folder gone, which `git worktree add` refuses, so that listing goes first. Only
 * then: Git would remove a clean worktree that stands.
 */
export function restoreCommand(worktree: RemovedWorktree): string {
  const git = `git -C ${quote(worktree.repositoryRoot)}`;
  const path = quote(worktree.path);
  const head = quote(worktree.headRef);
  const unlisted = `[ -e ${path} ] || ${git} worktree remove ${path} 2>/dev/null; `;
  const detached = `${git} worktree add --detach ${path} ${head}`;
  const files = carriedDirectories(worktree)
    .map((directory) => ` && cp -Rp ${quote(`${directory}/.`)} ${quote(`${worktree.path}/`)}`)
    .join("");
  if (worktree.branch === null) return `${unlisted}${detached}${files}`;
  const branch = quote(`refs/heads/${worktree.branch}`);
  return `${unlisted}${git} merge-base --is-ancestor ${head} ${branch} 2>/dev/null && ${git} worktree add ${path} ${quote(worktree.branch)} || ${detached}${files}`;
}

/** The commands for all of them, the last closed first: one inside another closed before it. */
const restoreCommands = (worktrees: readonly RemovedWorktree[]) =>
  worktrees.toReversed().map(restoreCommand);

/** Rewrites the report under its file lock. One that cannot be read is never written over. */
async function update(
  path: string,
  change: (
    report: ConversationCleanupReport,
  ) => ConversationCleanupReport | Promise<ConversationCleanupReport>,
): Promise<"written" | "unreadable"> {
  return withPrivateFileLock(path, async () => {
    const reading = await readConversationCleanupReport(path);
    if (reading.status === "unreadable") return "unreadable";
    await writePrivateJsonFile(
      path,
      await change(reading.status === "read" ? reading.report : emptyReport()),
    );
    return "written";
  });
}

/**
 * Whether the worktree the record speaks of still stands, because its close died before it went.
 * Without the time it was made, one at its path counts as that one, and so does what cannot be read.
 */
export const standsStill = ({ path, madeAt }: RemovedWorktree) =>
  madeAt === undefined
    ? stands(path)
    : worktreeMadeAt(path).then(
        (now) => now === madeAt,
        () => true,
      );

/** The entry without the worktrees `gone` picks, or nothing when it had no other. */
function withoutWorktrees(
  entry: RemovedEntry,
  gone: (worktree: RemovedWorktree) => boolean,
): RemovedEntry[] {
  const worktrees = entry.worktrees.filter((item) => !gone(item));
  if (worktrees.length === entry.worktrees.length) return [entry];
  return worktrees.length === 0
    ? []
    : [{ ...entry, worktrees, restore: restoreCommands(worktrees) }];
}

/** The directories of files left out of the worktree at the path, oldest first. */
const leftDirectories = (
  { leftFiles = [] }: ConversationCleanupReport,
  workspaceId: string,
  path: string,
) =>
  leftFiles
    .filter((entry) => entry.workspaceId === workspaceId && entry.path === path)
    .flatMap((entry) => entry.directories);

/** The report's left files with the worktree's replaced by `directories`. */
function leftFilesWith(
  { leftFiles = [] }: ConversationCleanupReport,
  { workspaceId, path, directories, since }: LeftFiles,
): Pick<ConversationCleanupReport, "leftFiles"> {
  const others = leftFiles.filter(
    (entry) => entry.workspaceId !== workspaceId || entry.path !== path,
  );
  const now = directories.length === 0 ? [] : [{ workspaceId, path, directories, since }];
  return leftFiles.length + now.length === 0 ? {} : { leftFiles: [...others, ...now] };
}

/** The record of a worktree without its files, which others hold now. */
const inGitOnly = ({ lervoFiles: _, earlierFiles: __, ...inGit }: RemovedWorktree) => inGit;

/**
 * The report without the entries past their 30 days; `dropped` gets their worktrees, whose refs and
 * files go with them. A worktree that still stands, because its close died before it went, may have
 * its only copies among those files, so they stay, as files left out of it.
 */
async function withoutPast(
  report: ConversationCleanupReport,
  now: Date,
  dropped: RemovedWorktree[],
): Promise<ConversationCleanupReport> {
  const cutoff = now.getTime() - REMOVED_RETENTION_MS;
  const removed = report.removed
    .filter((entry) => Date.parse(entry.removedAt) >= cutoff)
    .slice(-MAXIMUM_REMOVED);
  let next: ConversationCleanupReport = { ...report, removed };
  for (const entry of report.removed) {
    if (removed.includes(entry)) continue;
    const { workspaceId } = entry;
    for (const worktree of entry.worktrees) {
      const { path } = worktree;
      const carried = carriedDirectories(worktree);
      const files = carried.length > 0 && (await standsStill(worktree));
      dropped.push(files ? inGitOnly(worktree) : worktree);
      if (!files) continue;
      const directories = [...leftDirectories(next, workspaceId, path), ...carried];
      const left = { workspaceId, path, directories, since: now.toISOString() };
      next = { ...next, ...leftFilesWith(next, left) };
    }
  }
  return next;
}

/**
 * Whether the latest entry goes on with this close, which it does for no second worktree at one
 * path: only one of the two can come back there. One for worktrees inside a place takes those of
 * the same day the owner has not seen yet, so none grows for as long as its place is worked in.
 */
function goesOn(
  last: RemovedEntry,
  closed: Closed,
  path: string,
  { acknowledgedAt }: ConversationCleanupReport,
  since: string,
): boolean {
  if (last.workspaceId !== closed.workspaceId || last.insidePlace !== closed.insidePlace)
    return false;
  if (last.worktrees.some((item) => item.path === path)) return false;
  if (closed.insidePlace === undefined) return true;
  const day = (time: string) => time.slice(0, "2026-12-25".length);
  const unseen = acknowledgedAt === null || last.removedAt > acknowledgedAt;
  return unseen && day(last.removedAt) === day(since);
}

/**
 * Adds a worktree that is about to be removed to its conversation's entry. An earlier close of it
 * that died gives its files to this one, and `dropped` gets its refs: the worktree itself still holds
 * their commits. A close that ended, of another worktree at the same path, stays as it is. `dropped`
 * also gets the worktrees past their days, never this one.
 */
export async function recordClosing(
  path: string,
  closed: Closed,
  worktree: RemovedWorktree,
  now: Date,
): Promise<{ written: "written" | "unreadable"; dropped: RemovedWorktree[] }> {
  const dropped: RemovedWorktree[] = [];
  const written = await update(path, async (report) => {
    const { workspaceId } = closed;
    const { path: place, madeAt } = worktree;
    const died = (item: RemovedWorktree) =>
      item.path === place && item.madeAt !== undefined && item.madeAt === madeAt;
    const ofIt = report.removed.filter((entry) => entry.workspaceId === workspaceId);
    const unfinished = ofIt.flatMap((entry) => entry.worktrees.filter(died));
    dropped.push(...unfinished.map(inGitOnly));
    const removed = report.removed.flatMap((entry) =>
      ofIt.includes(entry) ? withoutWorktrees(entry, died) : [entry],
    );
    const present = await withoutPast({ ...report, removed }, now, dropped);
    const earlierFiles = [
      ...leftDirectories(present, workspaceId, place),
      ...unfinished.flatMap(carriedDirectories),
    ];
    const stays = present.removed;
    const last = stays.at(-1);
    const since = now.toISOString();
    const open = last !== undefined && goesOn(last, closed, place, present, since) ? last : null;
    const worktrees = [
      ...(open?.worktrees ?? []),
      { ...worktree, ...(earlierFiles.length === 0 ? {} : { earlierFiles }) },
    ];
    const entry = {
      ...closed,
      removedAt: since,
      worktrees,
      restore: restoreCommands(worktrees),
    };
    return {
      ...present,
      ...leftFilesWith(present, { workspaceId, path: place, directories: [], since }),
      removed: [...stays.filter((item) => item !== open), entry],
    };
  });
  return { written, dropped };
}

/**
 * Takes one close back off the record, because its worktree was not removed. Files carried out of
 * it stay recorded, except in `returned`, which holds none any more.
 */
export function recordNotClosed(
  path: string,
  workspaceId: string,
  closed: RemovedWorktree,
  returned: string | undefined,
  now: Date,
): Promise<"written" | "unreadable"> {
  return update(path, (report) => {
    const isIt = ({ headRef }: RemovedWorktree) => headRef === closed.headRef;
    const recorded = report.removed.flatMap((entry) => entry.worktrees).find(isIt) ?? closed;
    const directories = [
      ...leftDirectories(report, workspaceId, closed.path),
      ...carriedDirectories(recorded),
    ].filter((directory) => directory !== returned);
    const left = { workspaceId, path: closed.path, directories, since: now.toISOString() };
    return {
      ...report,
      ...leftFilesWith(report, left),
      removed: report.removed.flatMap((entry) => withoutWorktrees(entry, isIt)),
    };
  });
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
  for (const entry of reading.report.kept)
    if (!entry.closed || (await stands(entry.path))) kept.push(entry);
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
