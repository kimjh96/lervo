import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type { AgentMemoryEntry } from "@lervo/repository-knowledge";

import { learnedAgentMemory } from "./agent-memory-read.js";
import {
  findAgentMemory,
  keepSearchedAgentMemory,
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
  /**
   * Replaced versions past `RECALL_REPLACED_LIMIT`, which the next recall opens, and texts past the
   * newest ones of a common word, when one of them could have been among the results.
   */
  unsearched: number;
}

/**
 * How often one recall looks at what no recall looked at. Once does, unless the rows were made again
 * after it, because they were damaged, or the store gained versions meanwhile.
 */
const LOOKS_LIMIT = 2;

/** The versions a look opened no readable text of, which every later recall tries again. */
interface Unlooked {
  /** Those known to be the agent's. */
  readonly unreadable: number;
  /** Those whose agent nothing names. */
  readonly unowned: number;
  /** All of them, also those since known to be another agent's. */
  readonly unread: number;
  /** The replaced ones past the limit. */
  readonly past: number;
}

/**
 * Opens the texts of `agentId`'s that no recall looked at yet: all current ones, and the newest
 * replaced ones up to the limit; the next recall goes on from there. What each is found by is kept,
 * so no recall opens it again to search it. An item is one agent's, so once its agent is known
 * another agent's texts are not opened. An item whose agent is not known, as one removed before
 * anything read it, says so only in its texts, which count toward the limit.
 */
async function lookAtNew(storage: KnowledgeStoreStorage, agentId: string): Promise<Unlooked> {
  const rows = readUnsearchedAgentMemory(storage, agentId);
  const replaced = rows
    .filter((row) => !row.current)
    .sort((left, right) => right.version - left.version);
  const looked = [
    ...rows.filter((row) => row.current),
    ...replaced.slice(0, RECALL_REPLACED_LIMIT),
  ];
  const texts = await readAgentMemoryTexts(
    storage,
    looked.map(({ contentHash }) => contentHash),
  );
  const opened = looked.flatMap((row) => {
    const entry = texts.get(row.contentHash) ?? null;
    return entry === null ? [] : [{ ...row, entry }];
  });
  // What is already known stands: an older text never takes an item from its agent.
  const ownerOf = new Map<string, string>();
  for (const { itemId, owner, itemIsTheirs } of rows)
    if (owner !== null || itemIsTheirs) ownerOf.set(itemId, owner ?? agentId);
  for (const { itemId, entry } of opened)
    if (!ownerOf.has(itemId)) ownerOf.set(itemId, entry.agentId);
  keepSearchedAgentMemory(storage, agentId, opened, learnedAgentMemory(opened, rows));
  const unread = looked.filter(({ contentHash }) => (texts.get(contentHash) ?? null) === null);
  return {
    unreadable: unread.filter(({ itemId }) => ownerOf.get(itemId) === agentId).length,
    unowned: unread.filter(({ itemId }) => !ownerOf.has(itemId)).length,
    unread: unread.length,
    past: Math.max(0, replaced.length - RECALL_REPLACED_LIMIT),
  };
}

/** The first `limit` found entries whose text can be read, and how many before them cannot. */
async function openFound(
  storage: KnowledgeStoreStorage,
  asked: Parameters<typeof findAgentMemory>[1],
  limit: number,
): Promise<AgentMemoryFound> {
  const texts = new Map<string, AgentMemoryEntry | null>();
  for (;;) {
    const unreadable = [...texts.values()].filter((entry) => entry === null).length;
    const { found, unsearched, passedOver } = findAgentMemory(storage, asked, limit + unreadable);
    const unopened = found.map((item) => item.contentHash).filter((hash) => !texts.has(hash));
    if (unopened.length === 0) {
      const results = found.flatMap(({ itemId, contentHash, version, current, score }) => {
        const entry = texts.get(contentHash) ?? null;
        return entry === null ? [] : [{ itemId, contentHash, version, current, entry, score }];
      });
      return { results, unreadable, unsearched, passedOver };
    }
    const opened = await readAgentMemoryTexts(storage, unopened);
    for (const hash of unopened) texts.set(hash, opened.get(hash) ?? null);
  }
}

/** What the rows answer: `unsearched` counts every version with a text no recall looked at. */
type AgentMemoryFound = Omit<AgentMemoryRecall, "unowned"> & { passedOver: number };

export async function recallAgentMemory(
  storage: KnowledgeStoreStorage,
  input: { agentId: string; query: string; conversationId: string | null; limit: number },
): Promise<AgentMemoryRecall> {
  const { agentId, conversationId, limit } = input;
  const terms = agentMemoryWords(input.query);
  if (terms.length === 0) return { results: [], unreadable: 0, unowned: 0, unsearched: 0 };
  const asked = { agentId, conversationId, words: terms.map(agentMemoryWordHash) };
  for (let looks = 1; ; looks += 1) {
    const { unreadable, unowned, unread, past } = await lookAtNew(storage, agentId);
    const found = await openFound(storage, asked, limit);
    // More than it left: the rows are not the ones it wrote to. What stays so is told as unsearched.
    if (found.unsearched > unread + past && looks < LOOKS_LIMIT) continue;
    return {
      results: found.results,
      unreadable: unreadable + found.unreadable,
      unowned,
      unsearched: Math.max(past, found.unsearched - unread) + found.passedOver,
    };
  }
}
