// An agent's memory a session received that is no longer delivered (ADR-0693), told with the
// owner-rule change: as memory, by its subject and why it stopped, never as an owner rule. Memory
// is not part of the owner rules' delivery set, so it asks for no acknowledgement.
import { agentMemoryDormancyText } from "./agent-memory-dormancy.js";
import type { AgentMemoryEntry } from "./agent-memory-entry.js";

const MEMORY_ID = /^memory_[a-f0-9]{24}$/u;
const SUBJECT_MARK = "subject:";

/** Whether an ID the session's delivered set holds is an agent memory item, not an owner rule. */
export const isAgentMemoryItemId = (id: string): boolean => MEMORY_ID.test(id);

/** Whether the delivered set's `received` for `id` says a memory's text came, not its subject line. */
export const isMemoryTextGiven = (id: string, received: string): boolean =>
  isAgentMemoryItemId(id) && !received.startsWith(SUBJECT_MARK);

export interface KnowledgeMemoryChange {
  itemId: string;
  /** The entry's subject, from the entry now or as received; null when neither can be read. */
  subject: string | null;
  /** Why it is no longer delivered, in one clause. */
  why: string;
}

/** The content hash the session received for a memory item, with or without its subject mark. */
export function receivedMemoryHash(received: string): string {
  return received.startsWith(SUBJECT_MARK) ? received.slice(SUBJECT_MARK.length) : received;
}

function planItemOf(entry: AgentMemoryEntry | null): string | null {
  const anchor = entry?.anchors.find((candidate) => candidate.kind === "plan_item");
  return anchor?.kind === "plan_item" ? anchor.itemId : null;
}

function whyDormant(entry: AgentMemoryEntry): string | null {
  const dormant = entry.dormant;
  return dormant == null ? null : agentMemoryDormancyText(dormant);
}

/**
 * The memory items in `delivered` that are no longer delivered: gone from the store, or at rest.
 * `current` holds the entries the store has now, by item ID; `earlier` reads an entry the session
 * received, by its content hash, when this host still has it.
 */
export function knowledgeMemoryChanges(input: {
  delivered: Readonly<Record<string, string>>;
  current: ReadonlyMap<string, AgentMemoryEntry>;
  earlier: (contentHash: string) => AgentMemoryEntry | null;
}): KnowledgeMemoryChange[] {
  const changes: KnowledgeMemoryChange[] = [];
  for (const [itemId, received] of Object.entries(input.delivered)) {
    if (!isAgentMemoryItemId(itemId)) continue;
    const now = input.current.get(itemId) ?? null;
    if (now !== null) {
      const why = whyDormant(now);
      if (why !== null) changes.push({ itemId, subject: now.subject, why });
      continue;
    }
    const before = input.earlier(receivedMemoryHash(received));
    const record = planItemOf(before);
    changes.push({
      itemId,
      subject: before?.subject ?? null,
      why:
        record === null
          ? "it is no longer in the store"
          : `it is no longer in the store; it was about record ${record}`,
    });
  }
  return changes.sort((left, right) => (left.itemId < right.itemId ? -1 : 1));
}

/** One line for a memory change: memory, by subject, never an owner rule. */
export function memoryChangeLine(change: KnowledgeMemoryChange): string {
  const subject =
    change.subject === null ? change.itemId : `"${change.subject}" (${change.itemId})`;
  return `Your memory ${subject} is no longer delivered: ${change.why}. It was memory, not an owner rule.`;
}
