import type { GitPushVerifySkippedAttentionItemV1 } from "@lervo/application-contract";

import type { GitPushVerifySkippedAttempt } from "./push-verify-skipped.js";

const MAXIMUM_AGENT_IDS = 8;
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/**
 * ADR-0704: one item while the last day holds an agent's push that skipped Git's hooks. Each was
 * refused before it ran, so the item only says who tried; nothing is the owner's to do.
 */
export function gitPushVerifySkippedAttentionItems(
  attempts: readonly GitPushVerifySkippedAttempt[] | null | undefined,
): GitPushVerifySkippedAttentionItemV1[] {
  if (attempts === null || attempts === undefined || attempts.length === 0) return [];
  const agentIds = [
    ...new Set(attempts.flatMap((attempt) => (attempt.agentId === null ? [] : [attempt.agentId]))),
  ];
  const unattributed = attempts.filter((attempt) => attempt.agentId === null).length;
  const who = [
    agentIds.length === 0 ? null : agentIds.slice(0, MAXIMUM_AGENT_IDS).join(", "),
    unattributed === 0 ? null : `${plural(unattributed, "session")} no launch record names`,
  ]
    .filter((part) => part !== null)
    .join(" and ");
  return [
    {
      schemaVersion: 1,
      kind: "git_push_verify_skipped",
      itemId: "git_push_verify_skipped",
      state: "observed",
      count: attempts.length,
      firstAt: attempts[0]!.at,
      since: attempts.at(-1)!.at,
      agentIds: agentIds.slice(0, MAXIMUM_AGENT_IDS),
      unattributed,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction:
        `Lervo refused ${plural(attempts.length, "push")} that skipped the repository's ` +
        `pre-push check, from ${who}, since ${attempts[0]!.at}. Nothing left the host ` +
        `unchecked, and nothing needs doing.`,
    },
  ];
}
