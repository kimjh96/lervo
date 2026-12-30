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
  type KnowledgeStoreEvent,
} from "@lervo/repository-knowledge";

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
  versionsOf,
  type KnowledgeStoreHead,
  type LearnedAgentMemory,
} from "./agent-memory-rows-draft.js";
import { searchedTextNumber, type SearchedAgentText } from "./agent-memory-words.js";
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

export interface AgentMemoryVersionRow {
  readonly itemId: string;
  readonly owner: string | null;
  readonly version: number;
  readonly contentHash: string;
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
  for (const table of ["head", "items", "versions", "owners", "rules", "requests"])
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

/**
 * The item `itemId`, whose ID proves that it is `agentId`'s, or none while only a text says whose
 * it is. It is checked against the item's latest version, which another row holds: a lost row leaves
 * its versions, and an item without either is one the store never had. So one subject costs the same
 * however much its agent remembers, also a subject the agent has nothing on.
 */
function provenItem(database: DatabaseSync, agentId: string, itemId: string): AgentMemoryRow[] {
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

/** Every version with a text that is `agentId`'s, or that no read opened yet, the oldest first. */
export function readAgentMemoryVersionRows(
  storage: KnowledgeStoreStorage,
  agentId: string,
): AgentMemoryVersionRow[] {
  return withRows(storage, (database) => heldVersions(database, agentId));
}

function heldVersions(database: DatabaseSync, agentId: string): AgentMemoryVersionRow[] {
  return [agentId, UNKNOWN_OWNER].flatMap((owner) => {
    const rows = all<Omit<AgentMemoryVersionRow, "contentHash"> & { contentHash: string | null }>(
      database,
      `SELECT item_id AS itemId, NULLIF(owner, '') AS owner, version, content_hash AS contentHash
         FROM versions WHERE owner = ? ORDER BY version`,
      owner,
    );
    requireHeld(database, versionsOf(owner), rows);
    return rows.flatMap(({ contentHash, ...row }) =>
      contentHash === null ? [] : [{ ...row, contentHash }],
    );
  });
}

/** What `agentId`'s texts are found by, by content hash, each row checked against its number. */
function searchedTexts(database: DatabaseSync, agentId: string): Map<string, SearchedAgentText> {
  const rows = all<SearchedAgentText & { held: string }>(
    database,
    `SELECT content_hash AS contentHash, conversation AS conversationId, words, held
     FROM searched WHERE agent = ?`,
    agentId,
  );
  return new Map(
    rows.map(({ held, ...text }) => {
      if (searchedTextNumber(agentId, text) !== held)
        throw new AgentMemoryRowsDamaged("The words of an agent's text are not what was written.");
      return [text.contentHash, text];
    }),
  );
}

/** A version as a search looks at it: `searched` is null until a recall opened its text. */
export interface AgentMemorySearchRow extends AgentMemoryVersionRow {
  /** Whether its text is the one its item holds now. */
  readonly current: boolean;
  readonly searched: SearchedAgentText | null;
}

/** The versions `readAgentMemoryVersionRows` gives, each with what a recall kept of its text. */
export function readAgentMemorySearchRows(
  storage: KnowledgeStoreStorage,
  agentId: string,
): AgentMemorySearchRow[] {
  return withRows(storage, (database) => {
    const texts = searchedTexts(database, agentId);
    const now = new Map(
      [agentId, UNKNOWN_OWNER].flatMap((owner) =>
        heldItems(database, owner, false).map((item) => [item.itemId, item.contentHash] as const),
      ),
    );
    return heldVersions(database, agentId).map((row) => ({
      ...row,
      current: now.get(row.itemId) === row.contentHash,
      searched: texts.get(row.contentHash) ?? null,
    }));
  });
}

/**
 * Keeps what `agentId`'s newly opened texts are found by, and drops what no recall of it looks at
 * any more, so the rows stay within what one recall searches.
 */
export function keepSearchedAgentTexts(
  storage: KnowledgeStoreStorage,
  agentId: string,
  opened: readonly SearchedAgentText[],
  looked: readonly { readonly contentHash: string }[],
): void {
  if (opened.length === 0) return;
  const wanted = new Set(looked.map(({ contentHash }) => contentHash));
  withAgentMemoryDatabase(storage, (database) =>
    transaction(database, "BEGIN IMMEDIATE", () => {
      const drop = database.prepare("DELETE FROM searched WHERE agent = ? AND content_hash = ?");
      for (const { contentHash } of all<{ contentHash: string }>(
        database,
        "SELECT content_hash AS contentHash FROM searched WHERE agent = ?",
        agentId,
      ))
        if (!wanted.has(contentHash)) drop.run(agentId, contentHash);
      const keep = database.prepare("INSERT OR REPLACE INTO searched VALUES (?, ?, ?, ?, ?)");
      for (const text of opened)
        keep.run(
          agentId,
          text.contentHash,
          text.conversationId,
          text.words,
          searchedTextNumber(agentId, text),
        );
    }),
  );
}

/** Keeps whose each opened text is: its item's owner where the ID proves it, else that text's. */
export function keepLearnedAgentMemory(
  storage: KnowledgeStoreStorage,
  learned: readonly LearnedAgentMemory[],
): void {
  if (learned.length === 0) return;
  withAgentMemoryDatabase(storage, (database) =>
    transaction(database, "BEGIN IMMEDIATE", () => {
      const head = keptHead(database) ?? rebuild(database, storage);
      const draft = new RowsDraft(database, storage.manifest.projectId, head);
      for (const { itemId, contentHash, agentId, provenById } of learned)
        if (provenById) draft.itemOwner(itemId, agentId);
        else draft.textOwner(itemId, contentHash, agentId);
      draft.settle();
    }),
  );
}
