// One agent's part of the store's ledger, read by key (ADR-1116). A command that reads one agent's
// memory starts a new process, and the ledger it folded on from is one value of every item and
// version the store ever held. These rows hold what such a read needs: each memory item with its
// agent and versions, and the version and rule set the store is at. A read adds the events since
// the last one and then reads its own agent's rows, so it costs that agent's memory and what
// changed, not the store's history. The rows are a rebuildable projection (invariant 4).
import type { DatabaseSync } from "node:sqlite";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  KNOWLEDGE_STORE_LEDGER_EVENT_TYPES,
  knowledgeAuthority,
  ownerKnowledgeKind,
  type AgentMemoryEntry,
  type KnowledgeStoreEvent,
} from "@lervo/repository-knowledge";

import { addAgentTexts, findAgentTexts, type IndexedAgentText } from "./agent-memory-found-rows.js";
import {
  AgentMemoryRowsDamaged,
  transaction,
  withAgentMemoryDatabase,
} from "./agent-memory-rows-database.js";
import {
  all,
  HEAD,
  itemsOf,
  type KeptHead,
  MEMORY_ITEM,
  requireHeld,
  RowsDraft,
  UNKNOWN_OWNER,
  unsearchedOf,
  type KnowledgeStoreHead,
  type LearnedAgentMemory,
} from "./agent-memory-rows-draft.js";
import { eventsSince } from "./knowledge-store-events-since.js";
import { readKnowledgeStoreAtPlace } from "./knowledge-store.js";

/** A memory item: `owner` is null while only a text that no read opened yet says whose it is. */
export interface AgentMemoryRow {
  readonly itemId: string;
  readonly owner: string | null;
  /** Whether the item's ID proves that owner; else only the text it now holds says so. */
  readonly proven: boolean;
  /** The current text, or null for an item that was removed. */
  readonly contentHash: string | null;
  /** The store version that last changed it. */
  readonly version: number;
}

function keptHead(database: DatabaseSync): KeptHead | undefined {
  const [head] = all<KeptHead>(
    database,
    `SELECT seq, event_hash AS eventHash, version, rule_set_digest AS ruleSetDigest, authority
     FROM head`,
  );
  if (head !== undefined) requireHeld(database, HEAD, [head]);
  return head;
}

/**
 * Makes the rows from the store's whole ledger. The agents that IDs already proved of its items
 * stay, once each agent's rows are what it was given: a wrong agent would stay with them.
 */
function rebuild(database: DatabaseSync, storage: KnowledgeStoreStorage): KnowledgeStoreHead {
  const owned = all<{ owner: string }>(database, "SELECT DISTINCT owner FROM items").flatMap(
    ({ owner }) =>
      heldItems(database, owner, false).flatMap(({ itemId, proven }) =>
        proven ? [{ itemId, owner }] : [],
      ),
  );
  for (const table of [
    "head",
    "items",
    "versions",
    "owners",
    "rules",
    "requests",
    "texts",
    "words",
    "found",
  ])
    database.exec(`DELETE FROM ${table}`);
  const { ledger, seq, eventHash } = readKnowledgeStoreAtPlace(storage);
  const { projectId } = storage.manifest;
  const { version, ruleSetDigest } = ledger;
  const authority = knowledgeAuthority(ledger, projectId);
  const draft = new RowsDraft(database, projectId, { version, ruleSetDigest, authority });
  for (const requestId of ledger.requestVersions.keys()) draft.request(requestId);
  for (const item of ledger.items.values()) if (ownerKnowledgeKind(item.kind)) draft.rule(item);
  for (const [itemId, history] of ledger.history)
    if (MEMORY_ITEM.test(itemId))
      for (const change of history) draft.memoryVersion(itemId, change.version, change.contentHash);
  for (const { itemId, owner } of owned) draft.itemOwner(itemId, owner);
  return draft.close({ seq, eventHash });
}

/** Adds the store's events since the rows were last written, or makes them when they cannot be. */
function bringUp(database: DatabaseSync, storage: KnowledgeStoreStorage): KnowledgeStoreHead {
  const kept = keptHead(database);
  if (kept === undefined) return rebuild(database, storage);
  const draft = new RowsDraft(database, storage.manifest.projectId, kept);
  const place = eventsSince(storage, KNOWLEDGE_STORE_LEDGER_EVENT_TYPES, kept, (event) =>
    draft.apply({ type: event.type, payload: event.payload } as KnowledgeStoreEvent),
  );
  if (place === null) return rebuild(database, storage);
  return place.seq === kept.seq ? kept : draft.close(place);
}

/**
 * Runs `use` on rows that hold the store as it is now. While nothing changed since they were
 * written, no lock is taken, so reads do not wait for each other.
 */
function withRows<T>(
  storage: KnowledgeStoreStorage,
  use: (database: DatabaseSync, head: KnowledgeStoreHead) => T,
): T {
  return withAgentMemoryDatabase(storage, (database) => {
    const current = transaction(database, "BEGIN", () => {
      const kept = keptHead(database);
      if (kept === undefined) return null;
      const place = eventsSince(storage, KNOWLEDGE_STORE_LEDGER_EVENT_TYPES, kept, () => undefined);
      return place?.seq === kept.seq ? { answer: use(database, kept) } : null;
    });
    if (current !== null) return current.answer;
    return transaction(database, "BEGIN IMMEDIATE", () =>
      use(database, bringUp(database, storage)),
    );
  });
}

/** The store's version, its rule set, and whether the store or the repository holds the rules. */
export function readKnowledgeStoreHead(storage: KnowledgeStoreStorage): KnowledgeStoreHead {
  return withRows(storage, (_database, { version, ruleSetDigest, authority }) => ({
    version,
    ruleSetDigest,
    authority,
  }));
}

/** The items `owner` holds, or of them only those no ID proves, checked against what is kept. */
function heldItems(database: DatabaseSync, owner: string, unprovenOnly: boolean): AgentMemoryRow[] {
  const rows = all<Omit<AgentMemoryRow, "proven"> & { proven: number }>(
    database,
    `SELECT item_id AS itemId, NULLIF(owner, '') AS owner, proven, content_hash AS contentHash,
       version
     FROM items WHERE owner = ? ${unprovenOnly ? "AND proven = 0" : ""} ORDER BY place`,
    owner,
  ).map((row) => ({ ...row, proven: row.proven === 1 }));
  for (const proven of unprovenOnly ? [false] : [false, true])
    requireHeld(
      database,
      itemsOf(owner, proven),
      rows.filter((row) => row.proven === proven),
    );
  return rows;
}

/** The item's row, checked against its latest version, which another row holds. */
function itemNow(database: DatabaseSync, itemId: string) {
  const [row] = all<Omit<AgentMemoryRow, "proven" | "owner"> & { proven: number; owner: string }>(
    database,
    `SELECT item_id AS itemId, owner, proven, content_hash AS contentHash, version
     FROM items WHERE item_id = ?`,
    itemId,
  );
  const [latest] = all<Pick<AgentMemoryRow, "contentHash" | "version">>(
    database,
    `SELECT content_hash AS contentHash, version
     FROM versions WHERE item_id = ? ORDER BY version DESC LIMIT 1`,
    itemId,
  );
  if (latest?.version !== row?.version || latest?.contentHash !== row?.contentHash)
    throw new AgentMemoryRowsDamaged("An item of agents' memory is not at its latest version.");
  return row;
}

/**
 * The item `itemId`, whose ID proves that it is `agentId`'s, or none while only a text says whose
 * it is. It is checked against the item's latest version, which another row holds: a lost row leaves
 * its versions, and an item without either is one the store never had. So one subject costs the same
 * however much its agent remembers, also a subject the agent has nothing on.
 */
function provenItem(database: DatabaseSync, agentId: string, itemId: string): AgentMemoryRow[] {
  const row = itemNow(database, itemId);
  if (row === undefined) return [];
  if (row.proven !== 1) {
    // Whoever it is given to must have been given it.
    heldItems(database, row.owner, true);
    return [];
  }
  if (row.owner !== agentId)
    throw new AgentMemoryRowsDamaged("An item of agents' memory has an agent its ID denies.");
  return [{ ...row, proven: true }];
}

/**
 * The items that are `agentId`'s, and those with a text no read opened yet to tell whose it is.
 * With an `itemId`, of the items whose ID proves they are its own only that one.
 */
export function readAgentMemoryRows(
  storage: KnowledgeStoreStorage,
  agentId: string,
  itemId: string | null,
): AgentMemoryRow[] {
  return withRows(storage, (database) => [
    ...(itemId === null
      ? heldItems(database, agentId, false)
      : [...provenItem(database, agentId, itemId), ...heldItems(database, agentId, true)]),
    ...heldItems(database, UNKNOWN_OWNER, true),
  ]);
}

/** The items `itemIds` name as the store holds them now, without those it removed or never had. */
export function readAgentMemoryItemRows(
  storage: KnowledgeStoreStorage,
  itemIds: readonly string[],
): { itemId: string; contentHash: string; version: number }[] {
  return withRows(storage, (database) =>
    itemIds.flatMap((itemId) => {
      const { contentHash = null, version = 0 } = itemNow(database, itemId) ?? {};
      return contentHash === null ? [] : [{ itemId, contentHash, version }];
    }),
  );
}

/** A version with a text that no recall of its agent looked at yet. */
export interface UnsearchedAgentMemory {
  readonly itemId: string;
  /** The agent the row is given to: null while only the text says whose it is. */
  readonly owner: string | null;
  /** Whether another version of the item is known to be the asking agent's. */
  readonly itemIsTheirs: boolean;
  readonly version: number;
  readonly contentHash: string;
  /** Whether its text is the one its item holds now. */
  readonly current: boolean;
}

/** What the store gained of `agentId`'s, or of no agent known yet, since a recall looked at it. */
export function readUnsearchedAgentMemory(
  storage: KnowledgeStoreStorage,
  agentId: string,
): UnsearchedAgentMemory[] {
  return withRows(storage, (database) =>
    [agentId, UNKNOWN_OWNER].flatMap((owner) => {
      const rows = all<Omit<AgentMemoryRow, "proven"> & { itemIsTheirs: number }>(
        database,
        `SELECT item_id AS itemId, NULLIF(owner, '') AS owner, version, content_hash AS contentHash,
           EXISTS (SELECT 1 FROM versions AS other
                   WHERE other.item_id = versions.item_id AND other.owner = ?) AS itemIsTheirs
         FROM versions WHERE owner = ? AND searched = 0 ORDER BY version, item_id`,
        agentId,
        owner,
      );
      requireHeld(database, unsearchedOf(owner), rows);
      return rows.flatMap(({ contentHash, itemIsTheirs, ...row }) => {
        if (contentHash === null) return [];
        const current = itemNow(database, row.itemId)?.contentHash === contentHash;
        return [{ ...row, contentHash, itemIsTheirs: itemIsTheirs === 1, current }];
      });
    }),
  );
}

/** A text of the asking agent's that a word asked for was found in. */
export interface FoundAgentMemory extends IndexedAgentText {
  /** How many of the words asked for it is found by. */
  readonly score: number;
  /** Whether its item holds this text now. */
  readonly current: boolean;
}

/** Whether an indexed text is still `agentId`'s: an ID that proved another agent since takes it. */
function stillTheirs(
  database: DatabaseSync,
  agentId: string,
  text: IndexedAgentText,
  item: ReturnType<typeof itemNow>,
): boolean {
  const [kept] = all<{ contentHash: string | null; owner: string }>(
    database,
    "SELECT content_hash AS contentHash, owner FROM versions WHERE item_id = ? AND version = ?",
    text.itemId,
    text.version,
  );
  if (kept?.contentHash === text.contentHash) {
    if (kept.owner === agentId) return true;
    if (item?.proven === 1 && item.owner === kept.owner) return false;
  }
  throw new AgentMemoryRowsDamaged("A text of an agent has no version that gave it.");
}

/**
 * The first `count` texts of `agentId` that hold any of `words`, by how many of them and then the
 * newest first, those their items hold now before others of that version, of one conversation when it is named. With them, how many versions have a text no
 * recall looked at, which these texts cannot be from, and how many texts of a word were passed over.
 */
export function findAgentMemory(
  storage: KnowledgeStoreStorage,
  asked: { agentId: string; words: readonly Uint8Array[]; conversationId: string | null },
  count: number,
): { found: FoundAgentMemory[]; unsearched: number; passedOver: number } {
  const { agentId, words, conversationId } = asked;
  return withRows(storage, (database) => {
    const found: FoundAgentMemory[] = [];
    const { texts, passedOver } = findAgentTexts(database, agentId, words);
    for (const { score, ...text } of texts) {
      const last = found.at(-1);
      // Texts of one version and as many words stand together, so all of them are read to order them.
      if (found.length >= count && (last!.score !== score || last!.version !== text.version)) break;
      if (conversationId !== null && text.conversationId !== conversationId) continue;
      const item = itemNow(database, text.itemId);
      if (!stillTheirs(database, agentId, text, item)) continue;
      found.push({ ...text, score, current: item?.contentHash === text.contentHash });
    }
    found.sort(
      (left, right) =>
        right.score - left.score ||
        right.version - left.version ||
        Number(right.current) - Number(left.current) ||
        (left.itemId < right.itemId ? -1 : 1),
    );
    found.splice(count);
    const [waiting] = all<{ count: number }>(
      database,
      `SELECT COUNT(content_hash) AS count FROM versions WHERE owner IN (?, ?) AND searched = 0`,
      agentId,
      UNKNOWN_OWNER,
    );
    return { found, unsearched: waiting?.count ?? 0, passedOver: passedOver(found[count - 1]) };
  });
}

/** Keeps whose each opened text is: its item's owner where the ID proves it, else that text's. */
export function keepLearnedAgentMemory(
  storage: KnowledgeStoreStorage,
  learned: readonly LearnedAgentMemory[],
): void {
  if (learned.length > 0) learnInto(storage, learned, () => undefined);
}

/** A version whose text a recall opened. */
export type LookedAgentMemory = Omit<IndexedAgentText, "conversationId"> & {
  readonly entry: AgentMemoryEntry;
};

/**
 * Keeps whose each text is that a recall of `agentId` opened, and the words those of the agent are
 * found by, so no recall of the agent opens them again to search them.
 */
export function keepSearchedAgentMemory(
  storage: KnowledgeStoreStorage,
  agentId: string,
  looked: readonly LookedAgentMemory[],
  learned: readonly LearnedAgentMemory[],
): void {
  if (looked.length === 0) return;
  learnInto(storage, learned, (database, draft) => {
    const ownerOf = database.prepare(
      "SELECT owner FROM versions WHERE item_id = ? AND version = ?",
    );
    const theirs = looked.filter(({ itemId, version }) => {
      const kept = ownerOf.get(itemId, version) as { owner: string } | undefined;
      return kept?.owner === agentId;
    });
    addAgentTexts(
      database,
      agentId,
      theirs.filter(({ entry }) => entry.agentId === agentId),
    );
    for (const { itemId, version } of theirs) draft.searched(itemId, version);
  });
}

function learnInto(
  storage: KnowledgeStoreStorage,
  learned: readonly LearnedAgentMemory[],
  then: (database: DatabaseSync, draft: RowsDraft) => void,
): void {
  withAgentMemoryDatabase(storage, (database) =>
    transaction(database, "BEGIN IMMEDIATE", () => {
      const head = keptHead(database) ?? rebuild(database, storage);
      const draft = new RowsDraft(database, storage.manifest.projectId, head);
      for (const { itemId, contentHash, agentId, provenById } of learned)
        if (provenById) draft.itemOwner(itemId, agentId);
        else draft.textOwner(itemId, contentHash, agentId);
      then(database, draft);
      draft.settle();
    }),
  );
}
