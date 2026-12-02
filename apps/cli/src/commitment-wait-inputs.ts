// What a commitment's wait is decided from (ADR-0696), read one way for every caller of the wait
// function, the `Stop` gate and session start's wait labels: the teammates'
// messages that reached the holder.
import type { KnowledgeStoreStorage, ProjectStorage } from "@lervo/project-storage";
import { agentMemoryWaitRetired, type AgentMemoryEntry } from "@lervo/repository-knowledge";
import {
  commitmentWaitChecks,
  readAgentMemory,
  type AnswerDelivered,
  type CommitmentWaitCheck,
} from "@lervo/repository-knowledge-runtime";

/** The anchor check's share of a hook's budget: each probe, and the whole call. */
export const WAIT_ANCHOR_PROBE_MS = 3_000;
export const WAIT_ANCHOR_CALL_MS = 4_000;
/** The most records of each kind one decision reads, newest first: the event store's own bound. */
const ROOM_RECORDS = 1_000;

function newest(project: Pick<ProjectStorage, "events">, type: string) {
  const { events } = project;
  return (
    events.listNewestFirst?.({ types: [type], limit: ROOM_RECORDS }) ??
    events
      .list({ types: [type] })
      .slice(-ROOM_RECORDS)
      .reverse()
  );
}

/**
 * The teammates' messages that reached an agent as a turn, from the room's records: who mentioned
 * or answered whom (`room.mention.recorded`), and when its delivery reached the session
 * (`room.mention.delivered`).
 */
export function answersDelivered(project: Pick<ProjectStorage, "events">): AnswerDelivered[] {
  const agents = new Map<string, { fromAgentId: string; toAgentId: string }>();
  for (const { payload } of newest(project, "room.mention.recorded")) {
    const { mentionId, fromAgentId, toAgentId } = payload as Record<string, unknown>;
    if (
      typeof mentionId === "string" &&
      typeof fromAgentId === "string" &&
      typeof toAgentId === "string"
    )
      agents.set(mentionId, { fromAgentId, toAgentId });
  }
  return newest(project, "room.mention.delivered").flatMap(({ payload }) => {
    const { mentionId, occurredAt } = payload as Record<string, unknown>;
    const between = typeof mentionId === "string" ? agents.get(mentionId) : undefined;
    return between === undefined || typeof occurredAt !== "string"
      ? []
      : [{ ...between, deliveredAt: occurredAt }];
  });
}

/**
 * Session start's wait labels for an agent's entries: the wait function's outcome for each waiting
 * commitment, from the same deliveries the gate passes. Undefined when none of the entries waits.
 */
export async function sessionWaitChecks(input: {
  readonly storage: KnowledgeStoreStorage;
  readonly evidenceRoot: string;
  readonly openProject: (root: string) => Promise<ProjectStorage>;
  readonly entries: readonly { readonly entry: AgentMemoryEntry }[];
  /** Reads every agent's memory; the store's own reader unless a test stands in for it. */
  readonly readMemory?: typeof readAgentMemory;
}): Promise<
  ((stored: { itemId: string; entry: AgentMemoryEntry }) => CommitmentWaitCheck) | undefined
> {
  const waits = input.entries.some(({ entry }) => {
    const wait = entry.kind === "commitment" ? (entry.waitsOn ?? null) : null;
    return wait !== null && !agentMemoryWaitRetired(wait);
  });
  if (!waits) return undefined;
  // A memory item that does not read could be the other holder of a commitment handed over, so
  // every wait is named unchecked, as the gate does.
  const { entries: all, unreadable } = await (input.readMemory ?? readAgentMemory)(
    input.storage,
    null,
  );
  if (unreadable.length > 0) return () => ({ unchecked: "store_unreadable" });
  const project = await input.openProject(input.evidenceRoot);
  try {
    return commitmentWaitChecks({ all, answers: answersDelivered(project) });
  } finally {
    await project.close();
  }
}
