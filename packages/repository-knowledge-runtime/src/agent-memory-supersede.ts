import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { agentMemoryRemarked } from "@lervo/repository-knowledge";

import { AgentMemoryError, readAgentMemory, recordAgentMemory } from "./agent-memory-store.js";

/**
 * ADR-0726 decision 4: an entry that reverses an earlier one names it, and the earlier one stops
 * being delivered and points to the later one. Only an agent's own live entry on another subject
 * can be superseded; the earlier text stays in its history.
 */
export async function findSupersededMemory(
  storage: KnowledgeStoreStorage,
  input: { agentId: string; itemId: string; subject: string },
) {
  const found = (await readAgentMemory(storage, input.agentId)).entries.find(
    (stored) => stored.itemId === input.itemId,
  );
  if (found === undefined || found.entry.level !== "agent")
    throw new AgentMemoryError(
      "agent_memory_invalid",
      `${input.itemId} is not one of your own entries; nothing was recorded.`,
    );
  if (found.entry.subject === input.subject)
    throw new AgentMemoryError(
      "agent_memory_invalid",
      "A new text on the same subject already replaces it; --supersedes names another subject.",
    );
  if ((found.entry.dormant ?? null) !== null)
    throw new AgentMemoryError(
      "agent_memory_invalid",
      `${input.itemId} already rests; nothing was recorded.`,
    );
  return found;
}

/** What became of the entry a new one reverses. */
export type AgentMemorySupersedeOutcome =
  /** It rests, pointing to the new entry. */
  | "superseded"
  /** Something else put it to rest first; it stays as that left it. */
  | "already_resting"
  /** It kept changing, or left the store, so it was not put to rest. */
  | "not_superseded";

/** How often a rest that lost to another write reads the entry again and tries once more. */
const SUPERSEDE_ATTEMPTS = 3;

/**
 * Puts `superseded` to rest, pointing to `by`. Its version is the one read, so a write that
 * landed meanwhile, such as a check against canon or a scan, is read again and the rest written
 * on it; the new entry is already recorded whatever this returns (Bora, #1245).
 */
export async function supersedeAgentMemory(
  storage: KnowledgeStoreStorage,
  superseded: Awaited<ReturnType<typeof findSupersededMemory>>,
  by: string,
  now: Date,
): Promise<AgentMemorySupersedeOutcome> {
  const at = now.toISOString();
  let current = superseded;
  for (let attempt = 0; attempt < SUPERSEDE_ATTEMPTS; attempt += 1) {
    try {
      await recordAgentMemory(storage, {
        entry: agentMemoryRemarked(
          current.entry,
          { dormant: { reason: "superseded", by, at } },
          at,
        ),
        checkEvidence: async () => ({ verdict: "verified" }),
        expectedContentHash: current.contentHash,
      });
      return "superseded";
    } catch (error) {
      if (!(error instanceof AgentMemoryError) || error.code !== "agent_memory_superseded")
        throw error;
    }
    const again = (await readAgentMemory(storage, current.entry.agentId)).entries.find(
      (stored) => stored.itemId === current.itemId,
    );
    if (again === undefined) return "not_superseded";
    if ((again.entry.dormant ?? null) !== null) return "already_resting";
    current = again;
  }
  return "not_superseded";
}
