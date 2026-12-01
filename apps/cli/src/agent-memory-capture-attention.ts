import type { AgentMemoryCaptureSkippedAttentionItemV1 } from "@lervo/application-contract";

import type { AgentMemoryCaptureSkips } from "./agent-memory-capture-skips.js";

/**
 * One item while `Stop`s skip agent memory capture because the hosted launch records do not read
 * (ADR-0693). No agent is known, so no agent's health line can carry it; the owner sees it here.
 */
export function agentMemoryCaptureAttentionItems(
  skips: AgentMemoryCaptureSkips | null | undefined,
  observedAt: Date,
): AgentMemoryCaptureSkippedAttentionItemV1[] {
  if (skips === null || skips === undefined) return [];
  return [
    {
      schemaVersion: 1,
      kind: "agent_memory_capture_skipped",
      itemId: "agent_memory_capture_skipped",
      state: "action_required",
      reason: skips.reason,
      since: skips.lastAt,
      ageSeconds: Math.max(
        0,
        Math.floor((observedAt.getTime() - new Date(skips.lastAt).getTime()) / 1000),
      ),
      count: skips.count,
      actionOwner: "user",
      requiresUserAction: true,
      blocking: false,
      instruction:
        `Lervo could not read the hosted launch records, so it could not tell which agent ran ` +
        `${skips.count === 1 ? "a turn" : `${skips.count} turns`} since ${skips.firstAt} and ` +
        `captured no agent memory from ${skips.count === 1 ? "it" : "them"}. Make the hosted ` +
        `launch records readable; capture resumes at the next Stop that reads them.`,
    },
  ];
}
