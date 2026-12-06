import type { KnowledgeStoreStorage } from "@lervo/project-storage";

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

/** Puts `superseded` to rest, pointing to `by`; refused if it changed after it was read. */
export async function supersedeAgentMemory(
  storage: KnowledgeStoreStorage,
  superseded: Awaited<ReturnType<typeof findSupersededMemory>>,
  by: string,
  now: Date,
): Promise<void> {
  const at = now.toISOString();
  await recordAgentMemory(storage, {
    entry: { ...superseded.entry, dormant: { reason: "superseded", by, at }, recordedAt: at },
    checkEvidence: async () => ({ verdict: "verified" }),
    expectedContentHash: superseded.contentHash,
  });
}
