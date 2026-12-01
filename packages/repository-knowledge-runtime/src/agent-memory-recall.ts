import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { parseAgentMemoryEntry, type AgentMemoryEntry } from "@lervo/repository-knowledge";

import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";

/**
 * `lervo agent memory recall` (ADR-0693): an agent asks for its earlier entries, current or since
 * replaced, by lexical search over subject and text. Scoped to the asking agent, and to one
 * conversation when named. Every result is non-canonical and names where it came from.
 */
export interface RecalledAgentMemory {
  itemId: string;
  contentHash: string;
  version: number;
  /** Whether this is the entry in effect, or an earlier version a later entry replaced. */
  current: boolean;
  entry: AgentMemoryEntry;
  score: number;
}

const MAXIMUM_VERSIONS_READ = 512;

function words(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .split(/[^\p{L}\p{N}_/.-]+/u)
        .filter((word) => word.length >= 2),
    ),
  ];
}

export async function recallAgentMemory(
  storage: KnowledgeStoreStorage,
  input: { agentId: string; query: string; conversationId: string | null; limit: number },
): Promise<RecalledAgentMemory[]> {
  const terms = words(input.query);
  if (terms.length === 0) return [];
  const ledger = readKnowledgeStore(storage);
  const versions: { itemId: string; version: number; contentHash: string; current: boolean }[] = [];
  for (const [itemId, history] of ledger.history) {
    if (!itemId.startsWith("memory_")) continue;
    const current = ledger.items.get(itemId)?.contentHash ?? null;
    for (const change of history)
      if (change.contentHash !== null)
        versions.push({
          itemId,
          version: change.version,
          contentHash: change.contentHash,
          current: change.contentHash === current,
        });
  }
  versions.sort((left, right) => right.version - left.version);
  const found: RecalledAgentMemory[] = [];
  for (const version of versions.slice(0, MAXIMUM_VERSIONS_READ)) {
    const entry = await readKnowledgeContent(storage, version.contentHash).then(
      parseAgentMemoryEntry,
      () => null,
    );
    if (entry === null || entry.agentId !== input.agentId) continue;
    if (input.conversationId !== null && entry.workspaceId !== input.conversationId) continue;
    const haystack = new Set(words(`${entry.subject} ${entry.text}`));
    const score = terms.filter((term) => haystack.has(term)).length;
    if (score > 0) found.push({ ...version, entry, score });
  }
  // The same text kept across versions is one result: its newest version.
  const seen = new Set<string>();
  return found
    .sort((left, right) => right.score - left.score || right.version - left.version)
    .filter((item) => !seen.has(item.contentHash) && seen.add(item.contentHash) !== undefined)
    .slice(0, input.limit);
}
