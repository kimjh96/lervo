// ADR-0695: the conversation sweep's report as operating attention, after the fact. The owner
// sees what was removed until they acknowledge it, each conversation the sweep kept and why, and
// each cause that narrows the sweep, once while it holds.
import type {
  ConversationCleanupDegradedAttentionItemV1,
  ConversationsCleanedAttentionItemV1,
  ConversationsUnrecoverableAttentionItemV1,
} from "@lervo/application-contract";

import type {
  CleanupCause,
  CleanupNotice,
  ConversationCleanupReport,
  ReportReading,
} from "./conversation-cleanup-report.js";

/** Kept conversations one report names; the rest show once these are cleared. */
const MAXIMUM_UNRECOVERABLE = 16;
const MAXIMUM_TITLES = 10;

const KEPT_REASON_TEXT: Readonly<
  Record<ConversationsUnrecoverableAttentionItemV1["reason"], string>
> = {
  uncommitted_changes: "it holds uncommitted changes or new files",
  unpushed_commits: "it holds commits no remote branch or the default branch has",
  ignored_files: "it holds ignored files that cannot be rebuilt, such as `.env`",
  reflog_only_commits: "it holds commits only its HEAD reflog reaches",
  operation_in_progress: "a rebase, merge, cherry-pick, or bisect in it is unfinished",
  worktree_refs: "it holds refs only its worktree has",
  answer_owed: "an agent that is gone still owes it an answer",
};

const CAUSE_TEXT: Readonly<Record<CleanupCause, string>> = {
  gh_missing:
    "Lervo found no `gh` on this host, so it removes only conversations whose work is already in the default branch. Install `gh` and sign in with `gh auth login` to also remove conversations whose pull requests are merged or closed.",
  gh_failed:
    "`gh` could not list pull requests, so Lervo removes only conversations whose work is already in the default branch. Check `gh auth status`; the next sweep retries.",
  sweep_failed: "The last conversation sweep failed before it finished; the next sweep retries.",
  sweep_interrupted:
    "A conversation sweep started and never finished, for example because its process ended. Nothing it had not finished was removed; the next sweep continues.",
  older_rules:
    "A resident running an older Lervo skipped the conversation sweep, because newer rules swept this host. Restart that resident when you choose so it runs the installed version.",
  report_unreadable:
    "Lervo cannot read conversation-cleanup.json, so no conversation sweep runs: the rules version it records is unknown. Move the file aside rather than deleting it: it holds the 30 days of restore commands for removed conversations, and its rules version keeps an older Lervo from sweeping. The next sweep then starts a new report at its own rules version.",
};

function cleanedItem(
  report: ConversationCleanupReport,
  projectId: string,
): ConversationsCleanedAttentionItemV1[] {
  const seen = report.acknowledgedAt;
  const unseen = report.removed
    .filter((entry) => entry.projectId === projectId && (seen === null || entry.removedAt > seen))
    .sort((a, b) => b.removedAt.localeCompare(a.removedAt));
  const newest = unseen[0];
  const oldest = unseen.at(-1);
  if (newest === undefined || oldest === undefined) return [];
  const bytesFreed = unseen.reduce((total, entry) => total + entry.bytes, 0);
  return [
    {
      schemaVersion: 1,
      kind: "conversations_cleaned",
      itemId: `conversations_cleaned_${projectId}`,
      state: "informational",
      count: unseen.length,
      bytesFreed,
      titles: unseen.slice(0, MAXIMUM_TITLES).map((entry) => entry.title),
      since: oldest.removedAt,
      lastRemovedAt: newest.removedAt,
      actionOwner: "user",
      requiresUserAction: false,
      blocking: false,
      instruction:
        `Lervo removed ${unseen.length} finished conversation${unseen.length === 1 ? "" : "s"} ` +
        `of this project and freed ${bytesFreed} bytes. Each removal is in ` +
        "conversation-cleanup.json for 30 days with the `git worktree add` that brings it back. " +
        "Mention it in the turn report; `lervo workspace sweep acknowledge` marks it seen.",
    },
  ];
}

function unrecoverableItems(
  report: ConversationCleanupReport,
  projectId: string,
): ConversationsUnrecoverableAttentionItemV1[] {
  return report.kept
    .filter((entry) => entry.projectId === projectId)
    .slice(0, MAXIMUM_UNRECOVERABLE)
    .map((entry) => ({
      schemaVersion: 1,
      kind: "conversations_unrecoverable",
      itemId: `conversations_unrecoverable_${entry.workspaceId}`,
      state: "informational",
      workspaceId: entry.workspaceId,
      path: entry.path,
      title: entry.title,
      reason: entry.reason,
      bytes: entry.bytes,
      since: entry.since,
      actionOwner: "user",
      requiresUserAction: false,
      blocking: false,
      instruction:
        `"${entry.title}" is finished, but Lervo keeps ${entry.path} because ` +
        `${KEPT_REASON_TEXT[entry.reason]}. Lervo never removes it; save what it holds and ` +
        "remove it yourself if you no longer need it.",
    }));
}

function degradedItem(
  cause: CleanupCause,
  notice: CleanupNotice,
): ConversationCleanupDegradedAttentionItemV1 {
  const owner = cause === "report_unreadable";
  return {
    schemaVersion: 1,
    kind: "conversation_cleanup_degraded",
    itemId: `conversation_cleanup_degraded_${cause}`,
    state: owner
      ? "action_required"
      : cause === "gh_missing"
        ? "credentials_missing"
        : "lervo_debt",
    cause,
    detail: notice.detail,
    since: notice.since,
    lastSeenAt: notice.lastSeenAt,
    actionOwner: owner || cause === "gh_missing" ? "user" : "host resident",
    requiresUserAction: owner,
    blocking: false,
    instruction: CAUSE_TEXT[cause],
  };
}

/** The sweep's attention for one project; host-wide causes show in every project's report. */
export function conversationCleanupAttentionItems(
  reading: ReportReading | null | undefined,
  projectId: string,
  observedAt: Date,
) {
  if (reading === null || reading === undefined || reading.status === "absent") return [];
  if (reading.status === "unreadable") {
    const at = observedAt.toISOString();
    return [degradedItem("report_unreadable", { since: at, lastSeenAt: at, detail: null })];
  }
  const { report } = reading;
  return [
    ...cleanedItem(report, projectId),
    ...unrecoverableItems(report, projectId),
    ...Object.entries(report.notices).flatMap(([cause, notice]) =>
      notice === undefined ? [] : [degradedItem(cause as CleanupCause, notice)],
    ),
  ];
}
