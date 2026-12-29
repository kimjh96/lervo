import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type { AgentMemoryEntry } from "@lervo/repository-knowledge";

import { agentMemoryOwners, readAgentMemory } from "./agent-memory-read.js";
import { keepAgentMemoryOwners, readAgentMemoryVersionRows } from "./agent-memory-rows.js";
import { readAgentMemoryTexts } from "./agent-memory-texts.js";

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

/** The most replaced texts one recall reads, the newest first, so its cost has a bound. */
export const RECALL_REPLACED_LIMIT = 512;

/** What a recall found, and how much of the agent's memory it could not look through. */
export interface AgentMemoryRecall {
  results: RecalledAgentMemory[];
  /** The agent's versions whose text could not be read or parsed. */
  unreadable: number;
  /** Such versions of items whose agent neither the store's owners nor a text this recall read names. */
  unowned: number;
  /** Replaced versions past `RECALL_REPLACED_LIMIT`. */
  unsearched: number;
}

/**
 * The versions `agentId` wrote: its current entries, and the newest replaced texts. An item is one
 * agent's, so once its agent is known another agent's texts are not read. An item whose agent is
 * not known, as one removed before anything read it, says so only in its texts, which count toward
 * the limit.
 */
async function versionsOf(
  storage: KnowledgeStoreStorage,
  agentId: string,
): Promise<{ versions: AgentVersion[] } & Omit<AgentMemoryRecall, "results">> {
  const { entries } = await readAgentMemory(storage, agentId);
  const currentOf = new Map(entries.map((stored) => [stored.itemId, stored]));
  const rows = readAgentMemoryVersionRows(storage, agentId);
  const ownerOf = new Map(rows.flatMap(({ itemId, owner }) => (owner ? [[itemId, owner]] : [])));
  for (const itemId of currentOf.keys()) ownerOf.set(itemId, agentId);
  const versions: AgentVersion[] = [];
  const replaced: { itemId: string; version: number; contentHash: string }[] = [];
  for (const { itemId, version, contentHash } of rows) {
    const current = currentOf.get(itemId);
    if (contentHash === current?.contentHash)
      versions.push({ itemId, version, contentHash, current: true, entry: current.entry });
    else replaced.push({ itemId, version, contentHash });
  }
  replaced.sort((left, right) => right.version - left.version);
  const unread: string[] = [];
  const read: { itemId: string; entry: AgentMemoryEntry }[] = [];
  const searched = replaced.slice(0, RECALL_REPLACED_LIMIT);
  const texts = await readAgentMemoryTexts(
    storage,
    searched.map(({ contentHash }) => contentHash),
  );
  for (const text of searched) {
    const entry = texts.get(text.contentHash) ?? null;
    if (entry === null) {
      unread.push(text.itemId);
      continue;
    }
    read.push({ itemId: text.itemId, entry });
    // What is already known stands: an older text never takes an item from its agent.
    if (!ownerOf.has(text.itemId)) ownerOf.set(text.itemId, entry.agentId);
    if (entry.agentId === agentId) versions.push({ ...text, current: false, entry });
  }
  const unowned = new Set(rows.flatMap(({ itemId, owner }) => (owner === null ? [itemId] : [])));
  keepAgentMemoryOwners(
    storage,
    agentMemoryOwners(read.filter(({ itemId }) => unowned.has(itemId))),
  );
  return {
    versions,
    unreadable: unread.filter((itemId) => ownerOf.get(itemId) === agentId).length,
    unowned: unread.filter((itemId) => !ownerOf.has(itemId)).length,
    unsearched: Math.max(0, replaced.length - RECALL_REPLACED_LIMIT),
  };
}

export async function recallAgentMemory(
  storage: KnowledgeStoreStorage,
  input: { agentId: string; query: string; conversationId: string | null; limit: number },
): Promise<AgentMemoryRecall> {
  const terms = words(input.query);
  if (terms.length === 0) return { results: [], unreadable: 0, unowned: 0, unsearched: 0 };
  const { versions, ...missed } = await versionsOf(storage, input.agentId);
  const found: RecalledAgentMemory[] = [];
  for (const version of versions) {
    const { entry } = version;
    if (input.conversationId !== null && entry.workspaceId !== input.conversationId) continue;
    const known = foundBy(`${entry.subject} ${entry.text}`);
    const score = terms.filter((term) => known.has(term)).length;
    if (score > 0) found.push({ ...version, score });
  }
  // The same text kept across versions is one result: its newest version.
  const seen = new Set<string>();
  const results = found
    .sort((left, right) => right.score - left.score || right.version - left.version)
    .filter((item) => !seen.has(item.contentHash) && seen.add(item.contentHash) !== undefined)
    .slice(0, input.limit);
  return { results, ...missed };
}
