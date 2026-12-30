import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type { AgentMemoryEntry } from "@lervo/repository-knowledge";

import { learnedAgentMemory } from "./agent-memory-read.js";
import { AgentMemoryRowsPlace } from "./agent-memory-rows-database.js";
import {
  findAgentMemory,
  keepSearchedAgentMemory,
  readUnsearchedAgentMemory,
  type UnsearchedAgentMemory,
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
   * Replaced versions past `RECALL_REPLACED_LIMIT` and versions that kept coming while the recall
   * ran, which the next recall opens, and texts past the newest ones of a common word, when one of
   * them could have been among the results.
   */
  unsearched: number;
}

/**
 * How often one recall looks at what no recall looked at. Once does, unless the store gained versions
 * meanwhile, or the rows are others than it wrote to: made again because they were damaged, or in
 * memory since the file refused a write. The last happens once in a recall, also after another reason.
 */
const LOOKS_LIMIT = 3;

/** What a recall looked at for the first time and could not read, which the next one tries again. */
interface Looked {
  /** The versions known to be the agent's. */
  readonly unreadable: number;
  /** Those whose agent nothing names. */
  readonly unowned: number;
  /** Both, and those of items known to be another agent's, which are not told. */
  readonly unread: readonly UnsearchedAgentMemory[];
  /** The replaced versions past the limit. */
  readonly past: number;
}

/**
 * Opens the texts of `agentId`'s that no recall looked at yet: all current ones, and then the newest
 * replaced ones up to the limit; the next recall goes on from there. What each is found by is kept,
 * so no recall opens it again to search it. An item is one agent's, so once its current text says
 * whose it is another agent's replaced texts are not opened. An item whose agent is not known, as
 * one removed before anything read it, says so only in those, which count toward the limit.
 */
async function lookAtNew(rowsPlace: AgentMemoryRowsPlace, agentId: string): Promise<Looked> {
  const ownerOf = new Map<string, string>();
  const unread: UnsearchedAgentMemory[] = [];
  const open = async (rows: readonly UnsearchedAgentMemory[]) => {
    const texts = await readAgentMemoryTexts(
      rowsPlace.storage,
      rows.map(({ contentHash }) => contentHash),
    );
    const opened: (UnsearchedAgentMemory & { entry: AgentMemoryEntry })[] = [];
    for (const row of rows) {
      const entry = texts.get(row.contentHash) ?? null;
      if (entry === null) unread.push(row);
      else opened.push({ ...row, entry });
      // What is already known stands: an older text never takes an item from its agent.
      const owner = row.owner ?? (row.itemIsTheirs ? agentId : entry?.agentId);
      if (owner !== undefined && !ownerOf.has(row.itemId)) ownerOf.set(row.itemId, owner);
    }
    keepSearchedAgentMemory(rowsPlace, agentId, opened, learnedAgentMemory(opened, rows));
  };
  await open(readUnsearchedAgentMemory(rowsPlace, agentId).filter((row) => row.current));
  const replaced = readUnsearchedAgentMemory(rowsPlace, agentId)
    .filter((row) => !row.current)
    .sort((left, right) => right.version - left.version);
  await open(replaced.slice(0, RECALL_REPLACED_LIMIT));
  return {
    unreadable: unread.filter(({ itemId }) => ownerOf.get(itemId) === agentId).length,
    unowned: unread.filter(({ itemId }) => !ownerOf.has(itemId)).length,
    unread,
    past: Math.max(0, replaced.length - RECALL_REPLACED_LIMIT),
  };
}

/** The first `limit` found entries whose text can be read, and how many before them cannot. */
async function openFound(
  rowsPlace: AgentMemoryRowsPlace,
  asked: Parameters<typeof findAgentMemory>[1],
  unread: Looked["unread"],
  limit: number,
): Promise<AgentMemoryFound> {
  const texts = new Map<string, AgentMemoryEntry | null>();
  for (;;) {
    const unreadable = [...texts.values()].filter((entry) => entry === null).length;
    const count = limit + unreadable;
    const { found, unsearched, passedOver } = findAgentMemory(rowsPlace, asked, unread, count);
    const unopened = found.map((item) => item.contentHash).filter((hash) => !texts.has(hash));
    if (unopened.length === 0) {
      const results = found.flatMap(({ itemId, contentHash, version, current, score }) => {
        const entry = texts.get(contentHash) ?? null;
        return entry === null ? [] : [{ itemId, contentHash, version, current, entry, score }];
      });
      return { results, unreadable, unsearched, passedOver };
    }
    const opened = await readAgentMemoryTexts(rowsPlace.storage, unopened);
    for (const hash of unopened) texts.set(hash, opened.get(hash) ?? null);
  }
}

/** What the rows answer: `unsearched` counts the versions with a text no recall tried to open. */
type AgentMemoryFound = Omit<AgentMemoryRecall, "unowned"> & { passedOver: number };

export async function recallAgentMemory(
  storage: KnowledgeStoreStorage,
  input: { agentId: string; query: string; conversationId: string | null; limit: number },
): Promise<AgentMemoryRecall> {
  const { agentId, conversationId, limit } = input;
  const terms = agentMemoryWords(input.query);
  if (terms.length === 0) return { results: [], unreadable: 0, unowned: 0, unsearched: 0 };
  const asked = { agentId, conversationId, words: terms.map(agentMemoryWordHash) };
  const rowsPlace = new AgentMemoryRowsPlace(storage);
  for (let looks = 1; ; looks += 1) {
    const { unreadable, unowned, unread, past } = await lookAtNew(rowsPlace, agentId);
    const found = await openFound(rowsPlace, asked, unread, limit);
    // More than it left: the store or the rows changed. What stays so is told as unsearched.
    if (found.unsearched > past && looks < LOOKS_LIMIT) continue;
    return {
      results: found.results,
      unreadable: unreadable + found.unreadable,
      unowned,
      unsearched: found.unsearched + found.passedOver,
    };
  }
}
