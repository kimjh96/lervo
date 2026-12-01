import type { AgentMemoryUnattributedAttentionItemV1 } from "@lervo/application-contract";

import type { AgentMemoryUnattributed } from "./memory-session-agent.js";

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/**
 * One item while hooks cannot tell which agent a session runs as because the hosted launch
 * records do not read (ADR-0693). No agent is known, so no agent's health line can carry it.
 */
export function agentMemoryUnattributedAttentionItems(
  record: AgentMemoryUnattributed | null | undefined,
  observedAt: Date,
): AgentMemoryUnattributedAttentionItemV1[] {
  if (record === null || record === undefined) return [];
  const missed = [
    record.captures === 0 ? null : `captured no memory from ${plural(record.captures, "turn")}`,
    record.deliveries === 0
      ? null
      : `delivered no memory in ${plural(record.deliveries, "hook answer")}`,
  ].filter((part) => part !== null);
  return [
    {
      schemaVersion: 1,
      kind: "agent_memory_unattributed",
      itemId: "agent_memory_unattributed",
      state: "action_required",
      reason: record.reason,
      since: record.lastAt,
      ageSeconds: Math.max(
        0,
        Math.floor((observedAt.getTime() - new Date(record.lastAt).getTime()) / 1000),
      ),
      captures: record.captures,
      deliveries: record.deliveries,
      actionOwner: "user",
      requiresUserAction: true,
      blocking: false,
      instruction:
        `Lervo could not read the hosted launch records, so it could not tell which agent ` +
        `sessions run as and, since ${record.firstAt}, ${missed.join(" and ")}. Make the ` +
        `hosted launch records readable; memory resumes at the next hook that reads them.`,
    },
  ];
}
