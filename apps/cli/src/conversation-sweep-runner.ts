// ADR-0695: every caller of the conversation sweep goes through this runner: the resident core,
// the host resident, and `lervo workspace sweep`. It owns what the sweep itself does not: one
// sweep at a time on a host, the rules version, the gap between sweeps, `gh`, and the report.
import { isSqliteLockContention, withSqliteFileLock } from "@lervo/sqlite-connection";

import {
  type CleanupCause,
  type CleanupNotice,
  type ConversationCleanupReport,
  conversationCleanupReportPath,
  nextKept,
  readConversationCleanupReport,
  type RemovedEntry,
  removeExpiredCopies,
  restoreCommand,
  retainRemoved,
  type SweepCaller,
  updateConversationCleanupReport,
  workstreamCopiesDirectory,
} from "./conversation-cleanup-report.js";
import type {
  ConversationSweep,
  ConversationSweepResult,
  RemovedConversation,
  ShownConversations,
} from "./conversation-sweep-contract.js";
import { locateGh } from "./gh-executable.js";

/** The least time between two sweeps a resident starts. */
export const SWEEP_GAP_MS = 30 * 60 * 1000;
/**
 * How soon a sweep looks again while a conversation waits only on a pull request: a known deadline
 * for outside state, which no local change announces, not an idle timer (ADR-0695, ADR-0602).
 */
export const PULL_REQUEST_RECHECK_MS = 6 * 60 * 60 * 1000;

/** The next time to sweep: the sweep's own deadline, or sooner while pull requests are open. */
export function nextCheckOf(result: ConversationSweepResult, start: Date): string | null {
  if (result.waitingOnPullRequests === 0) return result.nextCheckAt;
  const recheck = new Date(start.getTime() + PULL_REQUEST_RECHECK_MS).toISOString();
  return result.nextCheckAt === null || result.nextCheckAt > recheck ? recheck : result.nextCheckAt;
}

/** Conversations one sweep removes at most. */
export const SWEEP_LIMIT = 20;
/** How long one sweep may start removals, so it never holds up the resident that runs it. */
export const SWEEP_BUDGET_MS = 5 * 60 * 1000;

export type SweepOutcome =
  /** Another sweep holds the host's sweep lock. */
  | { status: "busy" }
  /** The report cannot be read, so the rules version is unknown and nothing was swept. */
  | { status: "report_unreadable" }
  /** Newer rules swept this host, so these older ones did not. */
  | { status: "older_rules"; reportRulesVersion: number }
  | { status: "not_due"; dueAt: string }
  | { status: "failed"; startedAt: string }
  | { status: "swept"; result: ConversationSweepResult; startedAt: string; finishedAt: string };

export interface SweepRunOptions {
  caller: SweepCaller;
  /** List what a sweep would remove and keep; nothing is removed and the report is not written. */
  dryRun?: boolean;
  /**
   * Whether the ADE shows a conversation now; required, with no default, so no caller sweeps a
   * conversation the owner has open by leaving it out. The resident core passes a lookup of the
   * ADE's latest report, and never calls the runner before the ADE's first report. The host
   * resident passes `noConversationShown`, only while no resident core lives. A caller that
   * cannot know, such as `lervo workspace sweep` while a resident core lives, asks that core or
   * only runs a dry run.
   */
  isShown: ShownConversations;
  /** The least time since the last sweep; the owner's own `lervo workspace sweep` passes 0. */
  minimumGapMs?: number;
  reportPath?: string;
  now?: () => Date;
  locateGh?: () => Promise<string | null>;
}

const later = (a: string | null, b: string | null) =>
  a === null ? b : b === null ? a : a > b ? a : b;

function noticed(notice: CleanupNotice | undefined, at: string, detail: string | null = null) {
  return { since: notice?.since ?? at, lastSeenAt: at, detail };
}

function withNotice(
  report: ConversationCleanupReport,
  cause: CleanupCause,
  at: string,
  detail: string | null = null,
): ConversationCleanupReport {
  return {
    ...report,
    notices: { ...report.notices, [cause]: noticed(report.notices[cause], at, detail) },
  };
}

function without(
  notices: ConversationCleanupReport["notices"],
  causes: readonly CleanupCause[],
): ConversationCleanupReport["notices"] {
  return Object.fromEntries(
    Object.entries(notices).filter(([cause]) => !causes.includes(cause as CleanupCause)),
  );
}

/** The `gh` causes after a sweep: one standing notice per cause, cleared once pull requests read. */
function pullRequestNotices(
  notices: ConversationCleanupReport["notices"],
  gh: string | null,
  result: ConversationSweepResult,
  at: string,
): ConversationCleanupReport["notices"] {
  const rest = without(notices, ["gh_missing", "gh_failed"]);
  if (gh === null) return { ...rest, gh_missing: noticed(notices.gh_missing, at) };
  if (result.pullRequestFailure !== null)
    return { ...rest, gh_failed: noticed(notices.gh_failed, at, result.pullRequestFailure) };
  return rest;
}

/**
 * Whether the report already holds this removal: the same workspace at the same commit. A sweep
 * that died between reporting a removal and marking it `retired` leaves a `retiring` mark, and the
 * next sweep reports that conversation again while it settles the mark.
 */
function alreadyReported(removed: readonly RemovedEntry[], entry: RemovedConversation): boolean {
  return removed.some(
    (known) => known.workspaceId === entry.workspaceId && known.head === entry.head,
  );
}

function removalEntry(entry: RemovedConversation, at: Date): RemovedEntry {
  return { ...entry, removedAt: at.toISOString(), restore: restoreCommand(entry) };
}

/**
 * Records a finished sweep: its result, the removals `onRemoved` did not already record, and the
 * notices.
 */
function recordSweep(
  report: ConversationCleanupReport,
  input: {
    caller: SweepCaller;
    rulesVersion: number;
    gh: string | null;
    result: ConversationSweepResult;
    recorded: ReadonlySet<string>;
    startedAt: Date;
    finishedAt: Date;
  },
): ConversationCleanupReport {
  const { result, finishedAt } = input;
  const at = finishedAt.toISOString();
  const removed = result.removed
    .filter(
      (entry) => !input.recorded.has(entry.workspaceId) && !alreadyReported(report.removed, entry),
    )
    .map((entry) => removalEntry(entry, finishedAt));
  return {
    ...report,
    rulesVersion: Math.max(report.rulesVersion, input.rulesVersion),
    lastRunAt: at,
    lastRun: {
      caller: input.caller,
      judgedBy: result.judgedBy,
      removedCount: result.removed.length,
      keptCount: result.kept.length,
      bytesFreed: result.removed.reduce((total, entry) => total + entry.bytes, 0),
      stoppedBy: result.stoppedBy,
    },
    nextCheckAt: nextCheckOf(result, input.startedAt),
    removed: retainRemoved([...report.removed, ...removed], finishedAt),
    kept: nextKept(report.kept, result.kept, finishedAt),
    // A finished sweep settles a failed one and shows this host's rules are current.
    notices: pullRequestNotices(
      without(report.notices, ["sweep_failed", "older_rules"]),
      input.gh,
      result,
      at,
    ),
  };
}

/** A closed code for the notice: a `CommandFailure` code, never a message or a path. */
function failureCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/u.test(code) ? code : null;
}

/**
 * Runs one sweep under the host's sweep lock, a kernel-held lock its holder's exit releases. A
 * sweep that finds the lock held does nothing. A dry run writes nothing, so `lastRunAt` stays.
 */
export async function runConversationSweep(
  sweep: ConversationSweep,
  options: SweepRunOptions,
): Promise<SweepOutcome> {
  const path = options.reportPath ?? conversationCleanupReportPath();
  try {
    return await withSqliteFileLock(`${path}.sweep.lock`, () => sweepHeld(sweep, path, options), {
      waitMs: 0,
    });
  } catch (error) {
    if (isSqliteLockContention(error)) return { status: "busy" };
    throw error;
  }
}

async function sweepHeld(
  sweep: ConversationSweep,
  path: string,
  options: SweepRunOptions,
): Promise<SweepOutcome> {
  const now = options.now ?? (() => new Date());
  const dryRun = options.dryRun === true;
  const update = (change: (report: ConversationCleanupReport) => ConversationCleanupReport) =>
    updateConversationCleanupReport(path, sweep.rulesVersion, change);
  const reading = await readConversationCleanupReport(path);
  if (reading.status === "unreadable") return { status: "report_unreadable" };
  const report = reading.status === "read" ? reading.report : null;
  if (report !== null && report.rulesVersion > sweep.rulesVersion) {
    if (!dryRun)
      await update((current) =>
        withNotice(current, "older_rules", now().toISOString(), `rules_${sweep.rulesVersion}`),
      );
    return { status: "older_rules", reportRulesVersion: report.rulesVersion };
  }
  const start = now();
  const startedAt = start.toISOString();
  if (!dryRun) {
    // A sweep that died still counts toward the gap, so a sweep that crashes is not retried
    // every time a resident wakes.
    const last = report === null ? null : later(report.lastRunAt, report.startedAt);
    const dueAt =
      last === null ? null : new Date(Date.parse(last) + (options.minimumGapMs ?? SWEEP_GAP_MS));
    if (dueAt !== null && dueAt > start) return { status: "not_due", dueAt: dueAt.toISOString() };
    const written = await update((current) => {
      const died =
        current.startedAt !== null &&
        (current.lastRunAt === null || current.lastRunAt < current.startedAt);
      const marked = died ? withNotice(current, "sweep_interrupted", startedAt) : current;
      return {
        ...marked,
        rulesVersion: Math.max(marked.rulesVersion, sweep.rulesVersion),
        startedAt,
      };
    });
    if (written === "unreadable") return { status: "report_unreadable" };
  }
  const gh = await (options.locateGh ?? (() => locateGh()))();
  const recorded = new Set<string>();
  const onRemoved = async (entry: RemovedConversation) => {
    if (dryRun) return;
    const written = await update((current) =>
      alreadyReported(current.removed, entry)
        ? current
        : { ...current, removed: [...current.removed, removalEntry(entry, now())] },
    );
    if (written !== "written")
      throw Object.assign(new Error("The cleanup report could not record a removal."), {
        code: "cleanup_report_unwritable",
      });
    recorded.add(entry.workspaceId);
  };
  let result: ConversationSweepResult;
  try {
    result = await sweep.sweep({
      dryRun,
      limit: SWEEP_LIMIT,
      deadline: new Date(start.getTime() + SWEEP_BUDGET_MS),
      now: start,
      isShown: options.isShown,
      gh,
      workstreamCopies: workstreamCopiesDirectory(path),
      onRemoved,
    });
  } catch (error) {
    if (!dryRun)
      await update((current) =>
        withNotice(current, "sweep_failed", now().toISOString(), failureCode(error)),
      );
    return { status: "failed", startedAt };
  }
  const finished = now();
  if (!dryRun) {
    let before: RemovedEntry[] = [];
    let after: RemovedEntry[] = [];
    const written = await update((current) => {
      const next = recordSweep(current, {
        caller: options.caller,
        rulesVersion: sweep.rulesVersion,
        gh,
        result,
        recorded,
        startedAt: start,
        finishedAt: finished,
      });
      ({ removed: before } = current);
      ({ removed: after } = next);
      return next;
    });
    // A copy leaves with its entry, and only once the report no longer names it.
    if (written === "written") await removeExpiredCopies(path, before, after);
  }
  return { status: "swept", result, startedAt, finishedAt: finished.toISOString() };
}
