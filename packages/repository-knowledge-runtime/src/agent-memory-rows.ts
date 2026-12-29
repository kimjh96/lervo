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
  knowledgeRuleSetDigest,
  ownerKnowledgeKind,
  type KnowledgeAuthority,
  type KnowledgeItem,
  type KnowledgeStoreEvent,
} from "@lervo/repository-knowledge";

import { AgentMemoryRowsDamaged, withAgentMemoryDatabase } from "./agent-memory-rows-database.js";
import { eventsSince, type StorePlace } from "./knowledge-store-events-since.js";
import { readKnowledgeStoreAtPlace } from "./knowledge-store.js";

/** The ID of a memory item, whose hexadecimal digits are the hash that names it. */
const MEMORY_ITEM = /^memory_([0-9a-f]{24})$/u;
/** The owner of an item whose agent only its text says. */
const UNKNOWN_OWNER = "";
/** What the texts known to be an agent's are held under, apart from its items. */
const textsOf = (agentId: string) => `texts ${agentId}`;

/** Where the store is, as every reader of it needs. */
export interface KnowledgeStoreHead {
  readonly version: number;
  readonly ruleSetDigest: string;
  readonly authority: KnowledgeAuthority;
}

/**
 * A memory item: `owner` is null while only its text says whose it is, and `textAgent` is then the
 * agent of the current text, null when no read opened it yet.
 */
export interface AgentMemoryRow {
  readonly itemId: string;
  readonly owner: string | null;
  readonly textAgent: string | null;
  /** The current text, or null for an item that was removed. */
  readonly contentHash: string | null;
  /** The store version that last changed it. */
  readonly version: number;
}

export interface AgentMemoryVersionRow {
  readonly itemId: string;
  readonly owner: string | null;
  readonly textAgent: string | null;
  readonly version: number;
  readonly contentHash: string;
}

const all = <T>(database: DatabaseSync, sql: string, ...values: (string | number)[]): T[] =>
  database.prepare(sql).all(...values) as T[];

/** What a read that opened a text learned: whose it is, and whether its item's ID proves that. */
export interface LearnedAgentMemory {
  readonly itemId: string;
  readonly contentHash: string;
  readonly agentId: string;
  readonly provenById: boolean;
}

/** The rows as one read adds events to them; its writes are in the read's transaction. */
class RowsDraft {
  readonly #database: DatabaseSync;
  readonly #projectId: string;
  #head: KnowledgeStoreHead;
  #rulesChanged = false;
  readonly #held = new Map<string, bigint>();
  readonly #addItem;
  readonly #addVersion;
  readonly #addRequest;
  readonly #addRule;
  readonly #removeRule;

  constructor(database: DatabaseSync, projectId: string, head: KnowledgeStoreHead) {
    this.#database = database;
    this.#projectId = projectId;
    this.#head = head;
    this.#addItem = database.prepare(
      `INSERT INTO items (item_id, owner, content_hash, version) VALUES (?, ?, ?, ?)
       ON CONFLICT (item_id) DO UPDATE SET content_hash = excluded.content_hash, version = excluded.version`,
    );
    this.#addVersion = database.prepare("INSERT OR REPLACE INTO versions VALUES (?, ?, ?)");
    this.#addRequest = database.prepare("INSERT OR IGNORE INTO requests VALUES (?)");
    this.#addRule = database.prepare("INSERT OR REPLACE INTO rules VALUES (?, ?, ?)");
    this.#removeRule = database.prepare("DELETE FROM rules WHERE item_id = ?");
  }

  /** Counts an ID or hash in or out of what is held; the same call twice changes nothing. */
  #toggle(holder: string, id: string): void {
    const known = this.#held.get(holder) ?? heldBy(this.#database, holder);
    this.#held.set(holder, known ^ numberOf(id));
  }

  request(requestId: string): boolean {
    return this.#addRequest.run(requestId).changes === 1;
  }

  rule(item: Pick<KnowledgeItem, "itemId" | "kind"> & { contentHash: string | null }): void {
    if (item.contentHash !== null && ownerKnowledgeKind(item.kind))
      this.#addRule.run(item.itemId, item.kind, item.contentHash);
    else if (this.#removeRule.run(item.itemId).changes === 0) return;
    this.#rulesChanged = true;
  }

  memoryVersion(itemId: string, version: number, contentHash: string | null): void {
    const known = this.#database.prepare("SELECT 1 FROM items WHERE item_id = ?").get(itemId);
    if (known === undefined) this.#toggle(UNKNOWN_OWNER, itemId);
    this.#addItem.run(itemId, UNKNOWN_OWNER, contentHash, version);
    this.#addVersion.run(itemId, version, contentHash);
  }

  /** The agent of an item, which its ID proves, so it never changes. */
  owner(itemId: string, owner: string): void {
    const changed = this.#database
      .prepare("UPDATE items SET owner = ? WHERE item_id = ? AND owner = ?")
      .run(owner, itemId, UNKNOWN_OWNER);
    if (changed.changes === 0) return;
    this.#toggle(UNKNOWN_OWNER, itemId);
    this.#toggle(owner, itemId);
  }

  /** The agent of a text, which never changes under its content hash. */
  textAgent(contentHash: string, agentId: string): void {
    const added = this.#database
      .prepare("INSERT OR IGNORE INTO texts VALUES (?, ?)")
      .run(contentHash, agentId);
    if (added.changes === 1) this.#toggle(textsOf(agentId), contentHash);
  }

  /** One store event, by the rules `foldKnowledgeStoreOnto` folds it by. */
  apply(event: KnowledgeStoreEvent): void {
    if (event.type === "knowledge.migration.recorded") {
      const { repositoryId, phase } = event.payload;
      if (repositoryId !== this.#projectId) return;
      if (phase === "applied") this.#head = { ...this.#head, authority: "store" };
      else if (phase === "restored") this.#head = { ...this.#head, authority: "repository" };
      return;
    }
    if (event.type !== "knowledge.version.published") return;
    const { version, requestId, itemChanges } = event.payload;
    // Versions are dense and immutable; a replayed or out-of-order record is ignored.
    if (version !== this.#head.version + 1 || !this.request(requestId)) return;
    this.#head = { ...this.#head, version };
    for (const change of itemChanges) {
      this.rule(change);
      if (MEMORY_ITEM.test(change.itemId))
        this.memoryVersion(change.itemId, version, change.contentHash);
    }
  }

  /** Writes what the events came to, and that the rows hold the store up to `place`. */
  close(place: StorePlace): KnowledgeStoreHead {
    if (this.#rulesChanged)
      this.#head = {
        ...this.#head,
        ruleSetDigest: knowledgeRuleSetDigest(
          all<KnowledgeItem>(
            this.#database,
            "SELECT item_id AS itemId, kind, content_hash AS contentHash FROM rules",
          ),
        ),
      };
    const { version, ruleSetDigest, authority } = this.#head;
    this.#database
      .prepare("INSERT OR REPLACE INTO head VALUES (1, ?, ?, ?, ?, ?)")
      .run(place.seq, place.eventHash, version, ruleSetDigest, authority);
    this.settle();
    return this.#head;
  }

  /** Writes what each owner holds now. */
  settle(): void {
    const write = this.#database.prepare("INSERT OR REPLACE INTO owners VALUES (?, ?)");
    for (const [owner, held] of this.#held) write.run(owner, held.toString(16));
  }
}

/** The number an item ID or a content hash is written as, after its prefix. */
const numberOf = (id: string): bigint => BigInt(`0x${/[0-9a-f]+$/u.exec(id)?.[0] ?? "0"}`);

/**
 * The exclusive or of the numbers of what `owner` holds. Were an item or a text given to another
 * agent in the file, its own agent would not see that it is missing; this number says so, at the
 * cost of that agent's rows alone.
 */
function heldBy(database: DatabaseSync, owner: string): bigint {
  const row = database.prepare("SELECT held FROM owners WHERE owner = ?").get(owner) as
    { held: string } | undefined;
  return row === undefined ? 0n : BigInt(`0x${row.held}`);
}

type KeptHead = StorePlace & KnowledgeStoreHead;

function keptHead(database: DatabaseSync): KeptHead | undefined {
  return database
    .prepare(
      `SELECT seq, event_hash AS eventHash, version, rule_set_digest AS ruleSetDigest, authority
       FROM head`,
    )
    .get() as KeptHead | undefined;
}

/** Makes the rows from the store's whole ledger; the agents already known of its items stay. */
function rebuild(database: DatabaseSync, storage: KnowledgeStoreStorage): KnowledgeStoreHead {
  const owned = all<{ itemId: string; owner: string }>(
    database,
    "SELECT item_id AS itemId, owner FROM items WHERE owner <> ?",
    UNKNOWN_OWNER,
  );
  for (const table of ["head", "items", "versions", "texts", "owners", "rules", "requests"])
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
  for (const { itemId, owner } of owned) draft.owner(itemId, owner);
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

function transaction<T>(database: DatabaseSync, begin: string, run: () => T): T {
  database.exec(begin);
  let answer: T;
  try {
    answer = run();
  } catch (error) {
    try {
      database.exec("ROLLBACK");
    } catch {
      // Intentionally narrow: SQLite ended the transaction itself; the failure above is the reason.
    }
    throw error;
  }
  database.exec("COMMIT");
  return answer;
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

/** Refuses rows that are not what `holder` was given. */
function requireHeld(database: DatabaseSync, holder: string, ids: readonly string[]): void {
  if (ids.reduce((held, id) => held ^ numberOf(id), 0n) !== heldBy(database, holder))
    throw new AgentMemoryRowsDamaged(
      "The rows of agents' memory do not hold what they were given.",
    );
}

/** The items `owner` holds, checked against the number kept of them. */
function itemsOf(database: DatabaseSync, owner: string): AgentMemoryRow[] {
  const rows = all<AgentMemoryRow>(
    database,
    `SELECT item_id AS itemId, NULLIF(owner, '') AS owner, texts.agent AS textAgent,
       content_hash AS contentHash, version
     FROM items LEFT JOIN texts USING (content_hash) WHERE owner = ? ORDER BY place`,
    owner,
  );
  requireHeld(
    database,
    owner,
    rows.map((row) => row.itemId),
  );
  return rows;
}

/** Whether `agentId` may have written the text of a row, as far as its text's agent is known. */
const mayBe =
  (agentId: string) =>
  ({ textAgent }: { textAgent: string | null }) =>
    textAgent === null || textAgent === agentId;

/**
 * The items that are `agentId`'s or may be: its own, and of those whose agent only their text says,
 * the ones whose text is its own or was never opened. With an `itemId`, of its own only that one.
 */
export function readAgentMemoryRows(
  storage: KnowledgeStoreStorage,
  agentId: string,
  itemId: string | null,
): AgentMemoryRow[] {
  return withRows(storage, (database) => {
    const texts = all<{ contentHash: string }>(
      database,
      "SELECT content_hash AS contentHash FROM texts WHERE agent = ?",
      agentId,
    );
    requireHeld(
      database,
      textsOf(agentId),
      texts.map((text) => text.contentHash),
    );
    const unknown = itemsOf(database, UNKNOWN_OWNER).filter(mayBe(agentId));
    if (itemId === null) return [...itemsOf(database, agentId), ...unknown];
    const own = all<AgentMemoryRow>(
      database,
      `SELECT item_id AS itemId, owner, NULL AS textAgent, content_hash AS contentHash, version
       FROM items WHERE item_id = ? AND owner <> ?`,
      itemId,
      UNKNOWN_OWNER,
    );
    return [...own, ...unknown];
  });
}

/** Every version with a text that is `agentId`'s or may be, an item's oldest first. */
export function readAgentMemoryVersionRows(
  storage: KnowledgeStoreStorage,
  agentId: string,
): AgentMemoryVersionRow[] {
  return withRows(storage, (database) =>
    all<AgentMemoryVersionRow>(
      database,
      `SELECT item_id AS itemId, NULLIF(owner, '') AS owner, texts.agent AS textAgent,
         versions.version AS version, versions.content_hash AS contentHash
       FROM items JOIN versions USING (item_id)
         LEFT JOIN texts ON texts.content_hash = versions.content_hash
       WHERE owner IN (?, ?) AND versions.content_hash IS NOT NULL
       ORDER BY place, versions.version`,
      agentId,
      UNKNOWN_OWNER,
    ).filter(mayBe(agentId)),
  );
}

/** Keeps whose each opened text is: as its item's owner where the ID proves it, else by its hash. */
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
        if (provenById) draft.owner(itemId, agentId);
        else draft.textAgent(contentHash, agentId);
      draft.settle();
    }),
  );
}
