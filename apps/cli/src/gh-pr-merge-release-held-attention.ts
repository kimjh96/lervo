import type { GhPrMergeReleaseHeldAttentionItemV1 } from "@lervo/application-contract";

import {
  UNREADABLE_REASONS,
  type GhPrMergeReleaseHeldAttempt,
} from "./gh-pr-merge-release-held.js";

const MAXIMUM_AGENT_IDS = 8;
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/**
 * ADR-0712, ADR-0725, and ADR-0777: one item while the last day holds an agent's merge refused for
 * a release or for a review that does not approve its head. Each was refused before it ran, so the
 * item only says who tried; nothing is the owner's to do.
 */
export function ghPrMergeReleaseHeldAttentionItems(
  attempts: readonly GhPrMergeReleaseHeldAttempt[] | null | undefined,
): GhPrMergeReleaseHeldAttentionItemV1[] {
  if (attempts === null || attempts === undefined || attempts.length === 0) return [];
  const agentIds = [
    ...new Set(attempts.flatMap((attempt) => (attempt.agentId === null ? [] : [attempt.agentId]))),
  ];
  const unattributed = attempts.filter((attempt) => attempt.agentId === null).length;
  const unreadable = attempts.filter((attempt) =>
    UNREADABLE_REASONS.includes(attempt.reason),
  ).length;
  const reviewed = attempts.filter((attempt) => attempt.reason === "review_unapproved").length;
  const who = [
    agentIds.length === 0 ? null : agentIds.slice(0, MAXIMUM_AGENT_IDS).join(", "),
    unattributed === 0 ? null : `${plural(unattributed, "session")} no launch record names`,
  ]
    .filter((part) => part !== null)
    .join(" and ");
  return [
    {
      schemaVersion: 1,
      kind: "gh_pr_merge_release_held",
      itemId: "gh_pr_merge_release_held",
      state: "observed",
      count: attempts.length,
      unreadable,
      firstAt: attempts[0]!.at,
      since: attempts.at(-1)!.at,
      agentIds: agentIds.slice(0, MAXIMUM_AGENT_IDS),
      unattributed,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction:
        `Lervo refused ${plural(attempts.length, "merge")} into the base while a release held ` +
        `them: a merged CLI release without its tag, a release pull request behind the base, or ` +
        `its merge window` +
        `${reviewed === 0 ? "" : `, or a review that did not approve the head (${reviewed})`}` +
        `${unreadable === 0 ? "" : `, or Lervo could not tell (${unreadable})`}, from ` +
        `${who}, since ${attempts[0]!.at}. Nothing merged, and nothing needs doing.`,
    },
  ];
}
