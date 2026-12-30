import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type { AgentMemoryEntry } from "@lervo/repository-knowledge";

import { learnedAgentMemory } from "./agent-memory-read.js";
import {
  keepLearnedAgentMemory,
  keepSearchedAgentTexts,
  readAgentMemorySearchRows,
  type AgentMemorySearchRow,
} from "./agent-memory-rows.js";
import { readAgentMemoryTexts } from "./agent-memory-texts.js";
import {
  agentMemoryScore,
  agentMemoryWords,
  searchedAgentText,
  type SearchedAgentText,
} from "./agent-memory-words.js";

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

/** The most replaced texts one recall looks through, the newest first, so its cost has a bound. */
export const RECALL_REPLACED_LIMIT = 512;

/** What a recall found, and how much of the agent's memory it could not look through. */
export interface AgentMemoryRecall {
  results: RecalledAgentMemory[];
  /** The agent's versions whose text had to be opened and could not be read or parsed. */
  unreadable: number;
  /** Such versions of items whose agent neither the store's owners nor a text this recall read names. */
  unowned: number;
  /** Replaced versions past `RECALL_REPLACED_LIMIT`. */
  unsearched: number;
}

type Version = Omit<AgentMemorySearchRow, "searched"> & { readonly searched: SearchedAgentText };

/**
 * The versions `agentId` wrote, with what each is found by: its current entries, and the newest
 * replaced ones. A text is opened only while no row holds its words. An item is one agent's, so
 * once its agent is known another agent's texts are not opened. An item whose agent is not known,
 * as one removed before anything read it, says so only in its texts, which count toward the limit.
 */
async function versionsOf(
  storage: KnowledgeStoreStorage,
  agentId: string,
): Promise<{ versions: Version[] } & Omit<AgentMemoryRecall, "results">> {
  const rows = readAgentMemorySearchRows(storage, agentId);
  const replaced = rows
    .filter((row) => !row.current)
    .sort((left, right) => right.version - left.version);
  const looked = [
    ...rows.filter((row) => row.current),
    ...replaced.slice(0, RECALL_REPLACED_LIMIT),
  ];
  const unknown = looked.filter((row) => row.searched === null);
  const texts = await readAgentMemoryTexts(
    storage,
    unknown.map(({ contentHash }) => contentHash),
  );
  const opened = unknown.flatMap((row) => {
    const entry = texts.get(row.contentHash) ?? null;
    return entry === null ? [] : [{ ...row, entry }];
  });
  const ownerOf = new Map(rows.flatMap(({ itemId, owner }) => (owner ? [[itemId, owner]] : [])));
  for (const { itemId, current, entry } of opened)
    if (current && entry.agentId === agentId) ownerOf.set(itemId, agentId);
  // What is already known stands: an older text never takes an item from its agent.
  for (const { itemId, entry } of opened)
    if (!ownerOf.has(itemId)) ownerOf.set(itemId, entry.agentId);
  const learned = new Map(
    opened
      .filter(({ entry }) => entry.agentId === agentId)
      .map(({ contentHash, entry }) => [contentHash, searchedAgentText(contentHash, entry)]),
  );
  keepLearnedAgentMemory(storage, learnedAgentMemory(opened, rows));
  keepSearchedAgentTexts(storage, agentId, [...learned.values()], looked);
  const unread = unknown.filter(({ contentHash }) => (texts.get(contentHash) ?? null) === null);
  return {
    versions: looked.flatMap((row) => {
      const searched = row.searched ?? learned.get(row.contentHash);
      return searched === undefined ? [] : [{ ...row, searched }];
    }),
    unreadable: unread.filter(({ itemId }) => ownerOf.get(itemId) === agentId).length,
    unowned: unread.filter(({ itemId }) => !ownerOf.has(itemId)).length,
    unsearched: Math.max(0, replaced.length - RECALL_REPLACED_LIMIT),
  };
}

/** The first `limit` of `found` whose text can be read, and how many before them cannot. */
async function openFirst(
  storage: KnowledgeStoreStorage,
  found: readonly (Version & { readonly score: number })[],
  limit: number,
): Promise<{ results: RecalledAgentMemory[]; unreadable: number }> {
  const results: RecalledAgentMemory[] = [];
  let next = 0;
  while (results.length < limit && next < found.length) {
    const asked = found.slice(next, next + limit - results.length);
    next += asked.length;
    const texts = await readAgentMemoryTexts(
      storage,
      asked.map(({ contentHash }) => contentHash),
    );
    for (const { itemId, contentHash, version, current, score } of asked) {
      const entry = texts.get(contentHash) ?? null;
      if (entry !== null) results.push({ itemId, version, contentHash, current, entry, score });
    }
  }
  return { results, unreadable: next - results.length };
}

export async function recallAgentMemory(
  storage: KnowledgeStoreStorage,
  input: { agentId: string; query: string; conversationId: string | null; limit: number },
): Promise<AgentMemoryRecall> {
  const terms = agentMemoryWords(input.query);
  if (terms.length === 0) return { results: [], unreadable: 0, unowned: 0, unsearched: 0 };
  const { versions, ...missed } = await versionsOf(storage, input.agentId);
  const scoreOf = agentMemoryScore(terms);
  // The same text kept across versions is one result: its newest version.
  const seen = new Set<string>();
  const found = versions
    .filter(
      ({ searched }) =>
        input.conversationId === null || searched.conversationId === input.conversationId,
    )
    .map((version) => ({ ...version, score: scoreOf(version.searched.words) }))
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score || right.version - left.version)
    .filter((item) => !seen.has(item.contentHash) && seen.add(item.contentHash) !== undefined);
  const { results, unreadable } = await openFirst(storage, found, input.limit);
  return { results, ...missed, unreadable: missed.unreadable + unreadable };
}
