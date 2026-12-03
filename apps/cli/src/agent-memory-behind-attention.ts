import type { AgentMemoryBehindAttentionItemV1 } from "@lervo/application-contract";
import type { AgentMemoryBacklog } from "@lervo/repository-knowledge-runtime";

/** A queued turn older than this means capture is behind, not merely waiting for agents to rest. */
const BEHIND_MS = 24 * 60 * 60 * 1000;
/** How long a set-aside record is shown after its move. */
export const AGENT_MEMORY_SET_ASIDE_SHOWN_MS = 7 * 24 * 60 * 60 * 1000;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/**
 * One item while agent memory capture is behind (ADR-0693): the oldest queued turn ended more than
 * a day ago, or records were set aside in the last seven days. `backlog` counts only records set
 * aside within that window.
 */
export function agentMemoryBehindAttentionItems(
  backlog: AgentMemoryBacklog | null | undefined,
  observedAt: Date,
): AgentMemoryBehindAttentionItemV1[] {
  if (backlog === null || backlog === undefined) return [];
  const oldest = backlog.oldestEnqueuedAt;
  const late = oldest !== null && observedAt.getTime() - Date.parse(oldest) > BEHIND_MS;
  const setAside = backlog.unreadable + backlog.abandoned;
  const since = late ? oldest : backlog.newestSetAsideAt;
  if ((!late && setAside === 0) || since === null) return [];
  const parts = [
    late ? `${plural(backlog.queued, "turn")} wait for capture, the oldest since ${oldest}` : null,
    backlog.unreadable === 0 ? null : `${plural(backlog.unreadable, "record")} did not read`,
    backlog.abandoned === 0 ? null : `${plural(backlog.abandoned, "turn")} no call could settle`,
  ].filter((part) => part !== null);
  return [
    {
      schemaVersion: 1,
      kind: "agent_memory_behind",
      itemId: "agent_memory_behind",
      state: "informational",
      queued: backlog.queued,
      oldestEnqueuedAt: oldest,
      unreadable: backlog.unreadable,
      abandoned: backlog.abandoned,
      since,
      ageSeconds: Math.max(0, Math.floor((observedAt.getTime() - Date.parse(since)) / 1000)),
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction:
        `Agent memory capture is behind: ${parts.join("; ")}. Agents receive no memory from ` +
        `those turns until capture reads them; set-aside records stay under ` +
        `.lervo/state/knowledge/agent-memory/ for inspection.`,
    },
  ];
}
