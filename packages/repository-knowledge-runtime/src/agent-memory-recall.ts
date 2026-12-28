import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { parseAgentMemoryEntry, type AgentMemoryEntry } from "@lervo/repository-knowledge";

import { readAgentMemory } from "./agent-memory-read.js";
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

/** What a path or an ID is written with, and what separates its parts. */
const JOINERS = /[_/.-]+/u;
const JOINERS_AT_AN_END = /^[_/.-]+|[_/.-]+$/gu;
const MINIMUM_WORD_LENGTH = 2;

/** The words of `text`, a path or an ID as one word, without the punctuation beside it. */
function words(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .split(/[^\p{L}\p{N}_/.-]+/u)
        .map((word) => word.replace(JOINERS_AT_AN_END, ""))
        .filter((word) => word.length >= MINIMUM_WORD_LENGTH),
    ),
  ];
}

/**
 * The words `text` is found by: each word, and each part of a path or an ID. A query's own path
 * stays whole, so asking for one path does not find every entry that shares a directory with it.
 */
function foundBy(text: string): ReadonlySet<string> {
  const whole = words(text);
  return new Set([
    ...whole,
    ...whole
      .flatMap((word) => word.split(JOINERS))
      .filter((part) => part.length >= MINIMUM_WORD_LENGTH),
  ]);
}

type AgentVersion = Omit<RecalledAgentMemory, "score">;

/**
 * Every version `agentId` wrote that still reads. An item is one agent's, so its current entry, or
 * its newest text once it has none, says whose it is, and no other agent's older text is read.
 */
async function versionsOf(
  storage: KnowledgeStoreStorage,
  agentId: string,
): Promise<AgentVersion[]> {
  const ledger = readKnowledgeStore(storage);
  const { entries } = await readAgentMemory(storage, null);
  const currentOf = new Map(entries.map((stored) => [stored.itemId, stored]));
  const read = (contentHash: string) =>
    readKnowledgeContent(storage, contentHash).then(parseAgentMemoryEntry, () => null);
  const versions: AgentVersion[] = [];
  for (const [itemId, history] of ledger.history) {
    if (!itemId.startsWith("memory_")) continue;
    const current = currentOf.get(itemId);
    if (current !== undefined && current.entry.agentId !== agentId) continue;
    for (const { version, contentHash } of history.toReversed()) {
      if (contentHash === null) continue;
      const isCurrent = contentHash === current?.contentHash;
      const entry = isCurrent ? current.entry : await read(contentHash);
      if (entry === null) continue;
      if (entry.agentId !== agentId) break;
      versions.push({ itemId, version, contentHash, current: isCurrent, entry });
    }
  }
  return versions;
}

export async function recallAgentMemory(
  storage: KnowledgeStoreStorage,
  input: { agentId: string; query: string; conversationId: string | null; limit: number },
): Promise<RecalledAgentMemory[]> {
  const terms = words(input.query);
  if (terms.length === 0) return [];
  const found: RecalledAgentMemory[] = [];
  for (const version of await versionsOf(storage, input.agentId)) {
    const { entry } = version;
    if (input.conversationId !== null && entry.workspaceId !== input.conversationId) continue;
    const known = foundBy(`${entry.subject} ${entry.text}`);
    const score = terms.filter((term) => known.has(term)).length;
    if (score > 0) found.push({ ...version, score });
  }
  // The same text kept across versions is one result: its newest version.
  const seen = new Set<string>();
  return found
    .sort((left, right) => right.score - left.score || right.version - left.version)
    .filter((item) => !seen.has(item.contentHash) && seen.add(item.contentHash) !== undefined)
    .slice(0, input.limit);
}
