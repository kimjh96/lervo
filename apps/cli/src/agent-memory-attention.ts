// The agent memory items of the operating attention report (ADR-0693) and who acts on them.
import type { OperatingAttentionItemV1 } from "@lervo/application-contract";

import {
  agentMemoryInactiveAttentionItems,
  type AgentMemoryInactive,
} from "./agent-memory-inactive-attention.js";
import { agentMemoryUnattributedAttentionItems } from "./agent-memory-unattributed-attention.js";
import type { AgentMemoryUnattributed } from "./memory-session-agent.js";

export interface AgentMemoryAttentionSources {
  /** Hooks that could not tell the agent because the launch records did not read. */
  agentMemoryUnattributed?: AgentMemoryUnattributed | null;
  /** The repository's writer is below the schema agent memory needs, where agents work. */
  agentMemoryInactive?: AgentMemoryInactive | null;
}

export function agentMemoryAttentionItems(sources: AgentMemoryAttentionSources, observedAt: Date) {
  return [
    ...agentMemoryUnattributedAttentionItems(sources.agentMemoryUnattributed, observedAt),
    ...agentMemoryInactiveAttentionItems(sources.agentMemoryInactive),
  ];
}

const ATTENTION = "lervo application attention --json";

/** Who acts on an agent memory item, and how. */
export function agentMemoryStep(
  item: Extract<
    OperatingAttentionItemV1,
    { kind: "agent_memory_unattributed" | "agent_memory_inactive" }
  >,
) {
  if (item.kind === "agent_memory_inactive")
    return {
      // `lervo upgrade` raises the writer once every reader supports it, or names its blocker.
      actor: "repository upgrade",
      consequence: null,
      waitingSince: null,
      recommendation:
        `New agent memory is not kept in this repository (event schema ` +
        `${item.selectedSchemaVersion}, needs ${item.requiredSchemaVersion}); lervo upgrade raises the schema, or says why it cannot`,
      inspectCommand: "lervo upgrade",
    };
  // A hook cannot repair the host's launch records; only the owner can look at them.
  return item.recoveredAt === null
    ? {
        actor: "owner",
        consequence: "owner_host_file",
        waitingSince: item.since,
        recommendation: "Make the hosted launch records readable again",
        inspectCommand: ATTENTION,
      }
    : {
        // Recovered: nothing brings the lost memory back, so the item only tells what was lost.
        actor: "agent memory",
        consequence: null,
        waitingSince: item.recoveredAt,
        recommendation: `Name the ${item.captures} uncaptured turns in the turn report; their memory is not recovered`,
        inspectCommand: ATTENTION,
      };
}
