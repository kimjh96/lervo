// The versions a commitment's wait reads (ADR-0696, "When a wait ends"): every version the store
// keeps of the items on the commitment's subject, so the hand-off chain can be followed back. The
// `Stop` gate and event resume read it here, so both decide a wait from the same history.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { parseAgentMemoryEntry } from "@lervo/repository-knowledge";

import type { CommitmentHistoryVersion } from "./agent-commitment-wait.js";
import type { StoredAgentMemory } from "./agent-memory-store.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";

/** Versions of one item read back, newest first: far more than hand-offs repeat. */
const HISTORY_VERSIONS = 32;

/**
 * Every version of the items on `subject`, oldest first, and whether no item had more than the
 * bound; throws when one does not read.
 */
export async function subjectHistory(
  storage: KnowledgeStoreStorage,
  subject: string,
  all: readonly StoredAgentMemory[],
): Promise<{ versions: CommitmentHistoryVersion[]; complete: boolean }> {
  const ledger = readKnowledgeStore(storage);
  const versions: CommitmentHistoryVersion[] = [];
  let complete = true;
  for (const stored of all) {
    if (stored.entry.subject !== subject) continue;
    const every = ledger.history.get(stored.itemId) ?? [];
    if (every.length > HISTORY_VERSIONS) complete = false;
    const changes = every.slice(-HISTORY_VERSIONS);
    for (const change of changes) {
      if (change.contentHash === null) continue;
      const current = change === changes.at(-1);
      const entry = current
        ? stored.entry
        : parseAgentMemoryEntry(await readKnowledgeContent(storage, change.contentHash));
      if (entry === null) throw new Error("An agent memory version does not read.");
      versions.push({ itemId: stored.itemId, version: change.version, entry, current });
    }
  }
  versions.sort((left, right) => left.version - right.version);
  return { versions, complete };
}
