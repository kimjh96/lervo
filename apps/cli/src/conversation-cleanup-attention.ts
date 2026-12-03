// ADR-0700: the report of closed conversations as operating attention, after the fact. The owner
// sees what was closed until they acknowledge it, and each finished conversation that was kept.
import type {
  ConversationCleanupDegradedAttentionItemV1,
  ConversationsCleanedAttentionItemV1,
  ConversationsUnrecoverableAttentionItemV1,
} from "@lervo/application-contract";

import type { ConversationCleanupReport, ReportReading } from "./conversation-cleanup-report.js";

/** Kept conversations one report names; the rest show once these are cleared. */
const MAXIMUM_UNRECOVERABLE = 16;
const MAXIMUM_TITLES = 10;

const KEPT_REASON_TEXT: Readonly<
  Record<ConversationsUnrecoverableAttentionItemV1["reason"], string>
> = {
  uncommitted_changes: "it holds uncommitted changes or new files",
  hidden_changes: "it holds changes Git was told not to look at",
  ignored_files: "it holds files Git ignores that may be the only copy, such as `.env`",
  reflog_only_commits: "it holds commits no branch holds",
  operation_in_progress: "a rebase, merge, cherry-pick, or bisect in it is unfinished",
  worktree_refs: "it holds refs only its worktree has",
  in_use: "a program still runs in it",
  waits_for_integration: "a change of it waits for integration",
  not_checked: "Lervo could not check what it holds",
  not_removed: "its worktree could not be removed",
};

function cleanedItem(
  report: ConversationCleanupReport,
  projectId: string,
): ConversationsCleanedAttentionItemV1[] {
  const seen = report.acknowledgedAt;
  const unseen = report.removed
    .filter((entry) => entry.projectId === projectId && (seen === null || entry.removedAt > seen))
    .sort((a, b) => b.removedAt.localeCompare(a.removedAt));
  const branches = (report.prunedBranches ?? []).filter(
    (entry) => entry.projectId === projectId && (seen === null || entry.prunedAt > seen),
  );
  const times = [
    ...unseen.map((entry) => entry.removedAt),
    ...branches.map((entry) => entry.prunedAt),
  ].sort();
  const [since, last] = [times[0], times.at(-1)];
  if (since === undefined || last === undefined) return [];
  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  const closed =
    unseen.length === 0
      ? ""
      : `Lervo closed ${plural(unseen.length, "finished conversation")} of this project; each is ` +
        "in conversation-cleanup.json for 30 days with the `git worktree add` that brings it back. ";
  const pruned =
    branches.length === 0
      ? ""
      : `Lervo deleted ${plural(branches.length, "branch")} of its own whose work landed; each is ` +
        "in conversation-cleanup.json for 30 days with the `git branch` that brings it back. ";
  return [
    {
      schemaVersion: 1,
      kind: "conversations_cleaned",
      itemId: `conversations_cleaned_${projectId}`,
      state: "informational",
      count: unseen.length,
      titles: unseen.slice(0, MAXIMUM_TITLES).map((entry) => entry.title),
      since,
      lastRemovedAt: last,
      ...(branches.length === 0 ? {} : { prunedBranches: branches.length }),
      actionOwner: "user",
      requiresUserAction: false,
      blocking: false,
      instruction: `${closed}${pruned}Mention it in the turn report; \`lervo workspace sweep acknowledge\` marks it seen.`,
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
      closed: entry.closed,
      reason: entry.reason,
      since: entry.since,
      actionOwner: "user",
      requiresUserAction: false,
      blocking: false,
      instruction: entry.closed
        ? `"${entry.title}" is finished and closed. Lervo left ${entry.path} because ` +
          `${KEPT_REASON_TEXT[entry.reason]}. Remove it yourself when you no longer need it. ` +
          "Others may push to its branch, but Git opens a branch in one folder at a time: start " +
          "with `git switch --detach <branch>` and push with `git push origin HEAD:<branch>`."
        : `"${entry.title}" is finished, but it stays open because ` +
          `${KEPT_REASON_TEXT[entry.reason]} (${entry.path}).`,
    }));
}

/** The report's attention for one project. */
export function conversationCleanupAttentionItems(
  reading: ReportReading | null | undefined,
  projectId: string,
  observedAt: Date,
): (
  | ConversationsCleanedAttentionItemV1
  | ConversationsUnrecoverableAttentionItemV1
  | ConversationCleanupDegradedAttentionItemV1
)[] {
  if (reading === null || reading === undefined || reading.status === "absent") return [];
  if (reading.status === "unreadable")
    return [
      {
        schemaVersion: 1,
        kind: "conversation_cleanup_degraded",
        itemId: "conversation_cleanup_degraded_report_unreadable",
        state: "action_required",
        cause: "report_unreadable",
        since: observedAt.toISOString(),
        lastSeenAt: observedAt.toISOString(),
        actionOwner: "user",
        requiresUserAction: true,
        blocking: false,
        instruction:
          "Lervo cannot read conversation-cleanup.json, so it closes no finished conversation. " +
          "Move the file aside rather than deleting it: it holds the commands that bring closed " +
          "conversations back.",
      },
    ];
  return [
    ...cleanedItem(reading.report, projectId),
    ...unrecoverableItems(reading.report, projectId),
  ];
}
