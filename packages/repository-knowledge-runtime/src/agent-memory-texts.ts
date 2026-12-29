// Reads the texts of many agent memory versions at once. A command that needs an agent's whole
// memory waited for each text before it asked for the next, a thousand waits in a row on a busy
// host; the content store reads texts asked for together in groups (pli_c5bdf349).
import { boundedConcurrency } from "@lervo/orchestrator";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { parseAgentMemoryEntry, type AgentMemoryEntry } from "@lervo/repository-knowledge";

import { readKnowledgeContent } from "./knowledge-store.js";

/** The most texts asked for at once: what the content store's native groups take in flight. */
const TEXTS_AT_ONCE = 64;

/** The entry under each content hash, or null for one that cannot be read or parsed. */
export async function readAgentMemoryTexts(
  storage: KnowledgeStoreStorage,
  contentHashes: Iterable<string>,
): Promise<ReadonlyMap<string, AgentMemoryEntry | null>> {
  const atMost = boundedConcurrency(TEXTS_AT_ONCE);
  return new Map(
    await Promise.all(
      [...new Set(contentHashes)].map((contentHash) =>
        atMost(async () => {
          const entry = await readKnowledgeContent(storage, contentHash).then(
            parseAgentMemoryEntry,
            () => null,
          );
          return [contentHash, entry] as const;
        }),
      ),
    ),
  );
}
