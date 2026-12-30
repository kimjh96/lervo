import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentMemoryItemId,
  type AgentMemoryEntry,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

import { keepLearnedAgentMemory, readAgentMemoryRows } from "./agent-memory-rows.js";
import type { LearnedAgentMemory } from "./agent-memory-rows-draft.js";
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
 * time (pli_1592bd40). A read keeps only the hashes it met, so the memo never holds more than the
 * store. Readers share the entries, so they are frozen.
 *
 * `all` is the read of every agent, newest first, for as long as the store's ledger is the one it
 * was read from: a tool hook that writes nothing then lists no history again. A read that could not
 * read an entry keeps none, so the next one tries that entry again. A read of one agent uses the
 * memo of a read of all and leaves it.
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

interface AgentMemoryRead {
  entries: StoredAgentMemory[];
  unreadable: string[];
}

/** The entries of `items`, newest first, and the texts it read or knew by content hash. */
async function readItems(
  storage: KnowledgeStoreStorage,
  items: readonly { itemId: string; contentHash: string; version: number }[],
): Promise<AgentMemoryRead & { byHash: ReadonlyMap<string, AgentMemoryEntry> }> {
  const known = parsed.get(storage)?.byHash;
  const texts = await readAgentMemoryTexts(
    storage,
    items.map((item) => item.contentHash).filter((contentHash) => !known?.has(contentHash)),
  );
  const byHash = new Map<string, AgentMemoryEntry>();
  const entries: StoredAgentMemory[] = [];
  const unreadable: string[] = [];
  for (const { itemId, contentHash, version } of items) {
    const entry = frozen(known?.get(contentHash) ?? texts.get(contentHash) ?? null);
    if (entry === null) {
      unreadable.push(itemId);
      continue;
    }
    byHash.set(contentHash, entry);
    entries.push(Object.freeze({ itemId, contentHash, entry, version }));
  }
  entries.sort((left, right) => right.version - left.version);
  return { entries, unreadable, byHash };
}

async function readEveryAgent(storage: KnowledgeStoreStorage): Promise<AgentMemoryRead> {
  const ledger = readKnowledgeStore(storage);
  const remembered = parsed.get(storage)?.all;
  if (remembered?.ledger === ledger) return { entries: [...remembered.entries], unreadable: [] };
  const items = [...ledger.items.values()]
    .filter((item) => item.kind === "agent_memory")
    .map(({ itemId, contentHash }) => {
      const version = ledger.history.get(itemId)?.at(-1)?.version ?? ledger.version;
      return { itemId, contentHash, version };
    });
  const { entries, unreadable, byHash } = await readItems(storage, items);
  parsed.set(storage, { byHash, all: unreadable.length === 0 ? { ledger, entries } : null });
  return { entries: [...entries], unreadable };
}

/** What opening the texts of `opened` says of whose they are, for those no row said it of. */
export function learnedAgentMemory(
  opened: readonly { itemId: string; contentHash: string; entry: AgentMemoryEntry }[],
  rows: readonly { itemId: string; contentHash: string | null; owner: string | null }[],
): LearnedAgentMemory[] {
  const key = (of: { itemId: string; contentHash: string | null }) =>
    `${of.itemId} ${of.contentHash}`;
  const unknown = new Set(rows.filter((row) => row.owner === null).map(key));
  return opened
    .filter((text) => unknown.has(key(text)))
    .map(({ itemId, contentHash, entry: { agentId, subject } }) => ({
      itemId,
      contentHash,
      agentId,
      provenById: itemId === agentMemoryItemId(agentId, subject),
    }));
}

async function readOneAgent(
  storage: KnowledgeStoreStorage,
  agentId: string,
  subject: string | undefined,
): Promise<AgentMemoryRead> {
  const wanted = subject === undefined ? null : agentMemoryItemId(agentId, subject);
  const rows = readAgentMemoryRows(storage, agentId, wanted);
  const items = rows.flatMap(({ contentHash, ...row }) =>
    contentHash === null ? [] : [{ ...row, contentHash }],
  );
  const { entries, unreadable, byHash } = await readItems(storage, items);
  keepLearnedAgentMemory(storage, learnedAgentMemory(entries, rows));
  const remembered = parsed.get(storage);
  if (remembered === undefined || remembered.all === null)
    // A read of one subject passes over texts a whole read of the agent remembered.
    parsed.set(storage, {
      byHash: wanted === null ? byHash : new Map([...(remembered?.byHash ?? []), ...byHash]),
      all: null,
    });
  return { entries, unreadable };
}

/** The current entries of those of `itemIds` that are `agentId`'s; no other text is opened. */
export async function readAgentMemoryItems(
  storage: KnowledgeStoreStorage,
  agentId: string,
  itemIds: readonly string[],
): Promise<StoredAgentMemory[]> {
  if (itemIds.length === 0) return [];
  const wanted = new Set(itemIds);
  const items = readAgentMemoryRows(storage, agentId, null).flatMap(({ contentHash, ...row }) =>
    contentHash === null || !wanted.has(row.itemId) ? [] : [{ ...row, contentHash }],
  );
  const { entries } = await readItems(storage, items);
  return entries.filter(({ entry }) => entry.agentId === agentId);
}

/**
 * An agent's current entries, or every agent's for `null`, newest first. For one agent, only its own
 * rows of the store and texts are read, and texts no read opened yet to tell whose they are. An
 * entry whose content cannot be read or parsed is named in `unreadable`, never guessed at, unless
 * it is known to be another agent's.
 *
 * With a `subject`, only the agent's entries on it. The ID of an item whose agent is known is the
 * hash of its agent and subject, so of those only one is read (pli_c5bdf349).
 */
export async function readAgentMemory(
  storage: KnowledgeStoreStorage,
  agentId: string | null,
  subject?: string,
): Promise<AgentMemoryRead> {
  const { entries, unreadable } =
    agentId === null
      ? await readEveryAgent(storage)
      : await readOneAgent(storage, agentId, subject);
  return {
    entries: entries.filter(
      ({ entry }) =>
        (agentId === null || entry.agentId === agentId) &&
        (subject === undefined || entry.subject === subject),
    ),
    unreadable,
  };
}
