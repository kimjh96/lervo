// ADR-0700: the report of closed conversations as operating attention, after the fact. The owner
// sees what was closed until they acknowledge it, and each finished conversation that was kept.
import type {
  ConversationCleanupDegradedAttentionItemV1,
  OperatingAttentionItemV1,
  ConversationsCleanedAttentionItemV1,
  ConversationsUnrecoverableAttentionItemV1,
} from "@lervo/application-contract";
import { inOneOrder } from "@lervo/name-order-contract";

import type {
  ConversationCleanupReport,
  KeptEntry,
  ReportReading,
} from "./conversation-cleanup-report.js";

/** Kept conversations one report names; the rest show once these are cleared. */
const MAXIMUM_UNRECOVERABLE = 16;
const MAXIMUM_TITLES = 10;

/** Why a worktree was kept, after "because" or a colon. */
export const KEPT_REASON_TEXT: Readonly<
  Record<ConversationsUnrecoverableAttentionItemV1["reason"], string>
> = {
  uncommitted_changes: "it holds uncommitted changes or new files",
  hidden_changes: "it holds changes Git was told not to look at",
  ignored_files:
    "a directory Git ignores in it holds another repository, or more files than Lervo looks through",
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
  const removed = report.removed
    .filter((entry) => entry.projectId === projectId && (seen === null || entry.removedAt > seen))
    .sort((a, b) => inOneOrder(b.removedAt, a.removedAt));
  const unseen = removed.filter((entry) => entry.insidePlace === undefined);
  const worktrees = removed
    .filter((entry) => entry.insidePlace === true)
    .reduce((count, entry) => count + entry.worktrees.length, 0);
  const branches = (report.prunedBranches ?? []).filter(
    (entry) => entry.projectId === projectId && (seen === null || entry.prunedAt > seen),
  );
  const times = [
    ...removed.map((entry) => entry.removedAt),
    ...branches.map((entry) => entry.prunedAt),
  ].sort();
  const [since, last] = [times[0], times.at(-1)];
  if (since === undefined || last === undefined) return [];
  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  const closed =
    unseen.length === 0
      ? ""
      : `${plural(unseen.length, "conversation")} of this project closed, finished or removed by ` +
        "the owner; each is in conversation-cleanup.json for 30 days with the `git worktree add` that brings it back. ";
  const inside =
    worktrees === 0
      ? ""
      : `Lervo closed ${plural(worktrees, "worktree")} agents made inside their places, whose work ` +
        "landed; each is in conversation-cleanup.json for 30 days with the `git worktree add` that brings it back. ";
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
      ...(worktrees === 0 ? {} : { insideWorktrees: worktrees }),
      actionOwner: "user",
      requiresUserAction: false,
      blocking: false,
      instruction: `${closed}${inside}${pruned}Mention it in the turn report; \`lervo workspace sweep acknowledge\` marks it seen.`,
    },
  ];
}

function keptInstruction({ title, path, reason, closed, agentLeft }: KeptEntry): string {
  const because = KEPT_REASON_TEXT[reason];
  if (!closed) return `"${title}" is finished, but it stays open because ${because} (${path}).`;
  const whose =
    agentLeft === true
      ? `No agent worked in the folder of "${title}" any more when Lervo looked.`
      : `"${title}" is finished and closed.`;
  return (
    `${whose} Lervo left ${path} because ${because}. Remove it yourself when you no longer need ` +
    "it. Others may push to its branch, but Git opens a branch in one folder at a time: start " +
    "with `git switch --detach <branch>` and push with `git push origin HEAD:<branch>`."
  );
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
      instruction: keptInstruction(entry),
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

/** ADR-0700: who acts on what the closing of finished conversations left, and what they do. */
export function conversationCleanupStep(
  item: Extract<
    OperatingAttentionItemV1,
    {
      kind:
        "conversations_cleaned" | "conversations_unrecoverable" | "conversation_cleanup_degraded";
    }
  >,
) {
  const actor = "conversation cleanup";
  if (item.kind === "conversations_cleaned")
    return {
      actor,
      consequence: null,
      waitingSince: item.since,
      recommendation: `Mention the ${[
        ...(item.count === 0 ? [] : [`${item.count} closed conversations`]),
        ...(item.insideWorktrees === undefined
          ? []
          : [`${item.insideWorktrees} closed worktrees inside places`]),
        ...(item.prunedBranches === undefined ? [] : [`${item.prunedBranches} deleted branches`]),
      ].join(" and ")} in the turn report; lervo workspace sweep acknowledge marks them seen`,
    };
  if (item.kind === "conversations_unrecoverable")
    return {
      actor,
      consequence: null,
      waitingSince: item.since,
      recommendation: `${item.closed ? "Left" : "Open"}: ${item.path} (${item.reason})`,
    };
  return {
    // The file holds the commands that bring conversations back, so only the owner moves it.
    actor: "owner",
    consequence: "owner_host_file" as const,
    waitingSince: item.since,
    recommendation: "Move conversation-cleanup.json aside, keeping its restore commands",
  };
}
