import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentMemoryItemId,
  type AgentMemoryEntry,
  type KnowledgeItem,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

import { learnAgentMemoryOwners, readAgentMemoryOwners } from "./agent-memory-owners.js";
import { readAgentMemoryTexts } from "./agent-memory-texts.js";
import { readKnowledgeStore } from "./knowledge-store.js";
import { storeMemo } from "./knowledge-store-memo.js";

/** One entry of an agent's memory as the knowledge store holds it now (ADR-0693). */
export interface StoredAgentMemory {
  itemId: string;
  contentHash: string;
  entry: AgentMemoryEntry;
  /** The store version in which this entry became current. */
  version: number;
}

/**
 * Each store's parsed entries by content hash, kept across the store's opens (pli_95283bb6).
 * Content never changes under its hash, so a long-lived reader, such as the context server that
 * opens the store for every hook it serves or the anchor cycle that reads it several times a pass,
 * reads and verifies each entry once, not on every read; every entry used to be read from disk each
 * time (pli_1592bd40). A read keeps only the hashes the store names now, so the memo never holds
 * more than the store. Readers share the entries, so they are frozen.
 *
 * `all` is the read of every agent, newest first, for as long as the store's ledger is the one it
 * was read from: a tool hook that writes nothing then lists no history again. A read that could not
 * read an entry keeps none, so the next one tries that entry again; nor does a read of one agent.
 */
const parsed = storeMemo<{
  byHash: ReadonlyMap<string, AgentMemoryEntry>;
  all: { ledger: KnowledgeStoreLedger; entries: readonly StoredAgentMemory[] } | null;
}>();

function frozen<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const field of Object.values(value)) frozen(field);
  return value;
}

/**
 * An agent's current entries, or every agent's for `null`, newest first. For one agent, the texts of
 * items known to be another's are not opened. An entry whose content cannot be read or parsed is
 * named in `unreadable`, never guessed at, unless it is known to be another agent's.
 *
 * With a `subject`, only the agent's entries on it. An owner is known only of an item whose ID is the
 * hash of its agent and subject, so a known item with another ID is not on the subject and is not
 * opened either (pli_c5bdf349).
 */
export async function readAgentMemory(
  storage: KnowledgeStoreStorage,
  agentId: string | null,
  subject?: string,
): Promise<{ entries: StoredAgentMemory[]; unreadable: string[] }> {
  const of = (all: readonly StoredAgentMemory[]) =>
    all.filter(
      ({ entry }) =>
        (agentId === null || entry.agentId === agentId) &&
        (subject === undefined || entry.subject === subject),
    );
  const ledger = readKnowledgeStore(storage);
  const remembered = parsed.get(storage);
  if (remembered?.all?.ledger === ledger) {
    if (agentId !== null) learnAgentMemoryOwners(storage, ledger, remembered.all.entries);
    return { entries: of(remembered.all.entries), unreadable: [] };
  }
  const owners = agentId === null ? null : readAgentMemoryOwners(storage);
  const wanted =
    agentId === null || subject === undefined ? null : agentMemoryItemId(agentId, subject);
  const known = remembered?.byHash;
  const kept = new Map<string, AgentMemoryEntry>();
  const asked: KnowledgeItem[] = [];
  for (const item of ledger.items.values()) {
    if (item.kind !== "agent_memory") continue;
    const owner = owners?.get(item.itemId);
    if (owner !== undefined && (owner !== agentId || (wanted !== null && item.itemId !== wanted))) {
      const parsedBefore = known?.get(item.contentHash);
      if (parsedBefore !== undefined) kept.set(item.contentHash, parsedBefore);
      continue;
    }
    asked.push(item);
  }
  const texts = await readAgentMemoryTexts(
    storage,
    asked.map((item) => item.contentHash).filter((contentHash) => !known?.has(contentHash)),
  );
  const entries: StoredAgentMemory[] = [];
  const unreadable: string[] = [];
  for (const item of asked) {
    const entry = frozen(known?.get(item.contentHash) ?? texts.get(item.contentHash) ?? null);
    if (entry === null) {
      unreadable.push(item.itemId);
      continue;
    }
    kept.set(item.contentHash, entry);
    const version = ledger.history.get(item.itemId)?.at(-1)?.version ?? ledger.version;
    entries.push(
      Object.freeze({ itemId: item.itemId, contentHash: item.contentHash, entry, version }),
    );
  }
  entries.sort((left, right) => right.version - left.version);
  parsed.set(storage, {
    byHash: kept,
    all: agentId === null && unreadable.length === 0 ? { ledger, entries } : null,
  });
  if (agentId !== null) learnAgentMemoryOwners(storage, ledger, entries);
  return { entries: of(entries), unreadable };
}
