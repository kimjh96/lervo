import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type { AgentMemoryEntry } from "@lervo/repository-knowledge";

import { learnedAgentMemory } from "./agent-memory-read.js";
import {
  findAgentMemory,
  keepLearnedAgentMemory,
  readUnsearchedAgentMemory,
} from "./agent-memory-rows.js";
import { readAgentMemoryTexts } from "./agent-memory-texts.js";
import { agentMemoryWordHash, agentMemoryWords } from "./agent-memory-words.js";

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

/** The most replaced texts one recall opens to search them, the newest first. */
export const RECALL_REPLACED_LIMIT = 512;

/** What a recall found, and how much of the agent's memory it could not look through. */
export interface AgentMemoryRecall {
  results: RecalledAgentMemory[];
  /** The agent's versions whose text had to be opened and could not be read or parsed. */
  unreadable: number;
  /** Such versions of items whose agent neither the store's owners nor a text this recall read names. */
  unowned: number;
  /** Replaced versions past `RECALL_REPLACED_LIMIT`, which the next recall opens. */
  unsearched: number;
}

/**
 * Opens the texts of `agentId`'s that no recall looked at yet: all current ones, and the newest
 * replaced ones up to the limit; the next recall goes on from there. What each is found by is kept,
 * so no recall opens it again to search it. An item is one agent's, so once its agent is known
 * another agent's texts are not opened. An item whose agent is not known, as one removed before
 * anything read it, says so only in its texts, which count toward the limit.
 */
async function lookAtNew(
  storage: KnowledgeStoreStorage,
  agentId: string,
): Promise<Omit<AgentMemoryRecall, "results">> {
  const rows = readUnsearchedAgentMemory(storage, agentId);
  const replaced = rows
    .filter((row) => !row.current)
    .sort((left, right) => right.version - left.version);
  const looked = [
    ...rows.filter((row) => row.current),
    ...replaced.slice(0, RECALL_REPLACED_LIMIT),
  ];
  const read = await readAgentMemoryTexts(
    storage,
    looked.map(({ contentHash }) => contentHash),
  );
  const texts = new Map(
    [...read].flatMap(([hash, entry]) => (entry === null ? [] : [[hash, entry]])),
  );
  const opened = looked.flatMap((row) => {
    const entry = texts.get(row.contentHash);
    return entry === undefined ? [] : [{ ...row, entry }];
  });
  // What is already known stands: an older text never takes an item from its agent.
  const ownerOf = new Map(
    rows.flatMap(({ itemId, owner, itemIsTheirs }) =>
      owner !== null || itemIsTheirs ? [[itemId, owner ?? agentId]] : [],
    ),
  );
  for (const { itemId, entry } of opened)
    if (!ownerOf.has(itemId)) ownerOf.set(itemId, entry.agentId);
  keepLearnedAgentMemory(storage, learnedAgentMemory(opened, rows), { agentId, texts });
  const unread = looked.filter(({ contentHash }) => !texts.has(contentHash));
  return {
    unreadable: unread.filter(({ itemId }) => ownerOf.get(itemId) === agentId).length,
    unowned: unread.filter(({ itemId }) => !ownerOf.has(itemId)).length,
    unsearched: Math.max(0, replaced.length - RECALL_REPLACED_LIMIT),
  };
}

/** The first `limit` found entries whose text can be read, and how many before them cannot. */
async function openFound(
  storage: KnowledgeStoreStorage,
  asked: Parameters<typeof findAgentMemory>[1],
  limit: number,
): Promise<{ results: RecalledAgentMemory[]; unreadable: number }> {
  const texts = new Map<string, AgentMemoryEntry | null>();
  for (;;) {
    const unreadable = [...texts.values()].filter((entry) => entry === null).length;
    const found = findAgentMemory(storage, asked, limit + unreadable).slice(0, limit + unreadable);
    const unopened = found.map((item) => item.contentHash).filter((hash) => !texts.has(hash));
    if (unopened.length > 0) {
      for (const [hash, entry] of await readAgentMemoryTexts(storage, unopened))
        texts.set(hash, entry);
      continue;
    }
    const results = found.flatMap(({ itemId, contentHash, version, current, score }) => {
      const entry = texts.get(contentHash) ?? null;
      return entry === null ? [] : [{ itemId, contentHash, version, current, entry, score }];
    });
    return { results, unreadable };
  }
}

export async function recallAgentMemory(
  storage: KnowledgeStoreStorage,
  input: { agentId: string; query: string; conversationId: string | null; limit: number },
): Promise<AgentMemoryRecall> {
  const terms = agentMemoryWords(input.query);
  if (terms.length === 0) return { results: [], unreadable: 0, unowned: 0, unsearched: 0 };
  const missed = await lookAtNew(storage, input.agentId);
  const words = terms.map(agentMemoryWordHash);
  const { results, unreadable } = await openFound(storage, { ...input, words }, input.limit);
  return { results, ...missed, unreadable: missed.unreadable + unreadable };
}
