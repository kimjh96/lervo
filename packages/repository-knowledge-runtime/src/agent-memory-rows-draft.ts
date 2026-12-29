// How the store's events, and what a read learned from the texts it opened, become rows of agents'
// memory (ADR-1116), and the number that tells whether an owner still has every row it was given.
// When the rows are read, made, and brought up to the store is agent-memory-rows'.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  knowledgeRuleSetDigest,
  ownerKnowledgeKind,
  type KnowledgeAuthority,
  type KnowledgeItem,
  type KnowledgeStoreEvent,
} from "@lervo/repository-knowledge";

import { AgentMemoryRowsDamaged } from "./agent-memory-rows-database.js";
import type { StorePlace } from "./knowledge-store-events-since.js";

export const MEMORY_ITEM = /^memory_[0-9a-f]{24}$/u;
/** The owner of an item or a version whose agent only its text says, until a read opens it. */
export const UNKNOWN_OWNER = "";
/** What an owner's versions are held under, apart from its items. */
export const versionsOf = (owner: string) => `versions ${owner}`;

/** What a row of an item or of a version says beside its owner. */
export interface HeldRow {
  readonly itemId: string;
  readonly version: number;
  /** Null for an item that was removed. */
  readonly contentHash: string | null;
}

/** Where the store is, as every reader of it needs. */
export interface KnowledgeStoreHead {
  readonly version: number;
  readonly ruleSetDigest: string;
  readonly authority: KnowledgeAuthority;
}

/** What a read that opened a text learned: whose it is, and whether its item's ID proves that. */
export interface LearnedAgentMemory {
  readonly itemId: string;
  readonly contentHash: string;
  readonly agentId: string;
  readonly provenById: boolean;
}

export const all = <T>(database: DatabaseSync, sql: string, ...values: (string | number)[]): T[] =>
  database.prepare(sql).all(...values) as T[];

/** The rows as one read adds events to them; its writes are in the read's transaction. */
export class RowsDraft {
  readonly #database: DatabaseSync;
  readonly #projectId: string;
  #head: KnowledgeStoreHead;
  #rulesChanged = false;
  readonly #held = new Map<string, bigint>();
  readonly #setItem;
  readonly #addVersion;
  readonly #addRequest;
  readonly #addRule;
  readonly #removeRule;

  constructor(database: DatabaseSync, projectId: string, head: KnowledgeStoreHead) {
    this.#database = database;
    this.#projectId = projectId;
    this.#head = head;
    this.#setItem = database.prepare(
      `INSERT INTO items (item_id, owner, proven, content_hash, version) VALUES (?, ?, 0, ?, ?)
       ON CONFLICT (item_id) DO UPDATE SET owner = excluded.owner,
         content_hash = excluded.content_hash, version = excluded.version`,
    );
    this.#addVersion = database.prepare("INSERT OR REPLACE INTO versions VALUES (?, ?, ?, ?)");
    this.#addRequest = database.prepare("INSERT OR IGNORE INTO requests VALUES (?)");
    this.#addRule = database.prepare("INSERT OR REPLACE INTO rules VALUES (?, ?, ?)");
    this.#removeRule = database.prepare("DELETE FROM rules WHERE item_id = ?");
  }

  /** Counts a row in or out of what is held; the same call twice changes nothing. */
  #toggle(holder: string, row: HeldRow): void {
    const known = this.#held.get(holder) ?? heldBy(this.#database, holder);
    this.#held.set(holder, known ^ rowNumber(row));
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

  /** A new version, whose text is its item's owner's only where the item's ID proves that owner. */
  memoryVersion(itemId: string, version: number, contentHash: string | null): void {
    const known = this.#database
      .prepare(
        "SELECT owner, proven, version, content_hash AS contentHash FROM items WHERE item_id = ?",
      )
      .get(itemId) as (Omit<HeldRow, "itemId"> & { owner: string; proven: number }) | undefined;
    const owner = known?.proven === 1 ? known.owner : UNKNOWN_OWNER;
    const row = { itemId, version, contentHash };
    if (known !== undefined) {
      const replaced = { itemId, version: known.version, contentHash: known.contentHash };
      this.#toggle(known.owner, replaced);
      // No contract says one version changes an item once; the last change of it stands.
      if (known.version === version) this.#toggle(versionsOf(owner), replaced);
    }
    this.#toggle(owner, row);
    this.#toggle(versionsOf(owner), row);
    this.#setItem.run(itemId, owner, contentHash, version);
    this.#addVersion.run(itemId, version, contentHash, owner);
  }

  /** The agent of an item, which its ID proves, so it never changes, nor does that of a version. */
  itemOwner(itemId: string, owner: string): void {
    this.#give("items", (from) => from, owner, "item_id = ? AND proven = 0", itemId);
    this.#give("versions", versionsOf, owner, "item_id = ?", itemId);
    this.#database.prepare("UPDATE items SET proven = 1 WHERE item_id = ?").run(itemId);
  }

  /** The agent of a text: of the versions that hold it, and of its item while it is the current one. */
  textOwner(itemId: string, contentHash: string, owner: string): void {
    const which = "item_id = ? AND content_hash = ? AND owner = ?";
    const values = [itemId, contentHash, UNKNOWN_OWNER];
    this.#give("items", (from) => from, owner, which, ...values);
    this.#give("versions", versionsOf, owner, which, ...values);
  }

  /** Gives the rows of `table` that `which` names to `owner`, and counts them there. */
  #give(
    table: "items" | "versions",
    holder: (owner: string) => string,
    owner: string,
    which: string,
    ...values: string[]
  ): void {
    const rows = all<HeldRow & { owner: string }>(
      this.#database,
      `SELECT item_id AS itemId, version, content_hash AS contentHash, owner FROM ${table}
       WHERE ${which}`,
      ...values,
    );
    for (const row of rows) {
      this.#toggle(holder(row.owner), row);
      this.#toggle(holder(owner), row);
    }
    this.#database.prepare(`UPDATE ${table} SET owner = ? WHERE ${which}`).run(owner, ...values);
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

const HELD_NUMBER = /^[0-9a-f]+$/u;
const ROW_NUMBER_DIGITS = 32;
/** A number of all a row says beside its owner. */
const rowNumber = ({ itemId, version, contentHash }: HeldRow): bigint => {
  const digest = createHash("sha256").update(`${itemId} ${version} ${contentHash}`).digest("hex");
  return BigInt(`0x${digest.slice(0, ROW_NUMBER_DIGITS)}`);
};

/**
 * The exclusive or of the numbers of the rows `holder` holds. Were a row lost, changed, or given to
 * another agent in the file, its own agent would read less or another text and not know; this
 * number says so, at the cost of that agent's rows alone.
 */
function heldBy(database: DatabaseSync, holder: string): bigint {
  const row = database.prepare("SELECT held FROM owners WHERE owner = ?").get(holder) as
    { held: string } | undefined;
  if (row === undefined) return 0n;
  if (!HELD_NUMBER.test(row.held))
    throw new AgentMemoryRowsDamaged("What an owner of agents' memory holds is not a number.");
  return BigInt(`0x${row.held}`);
}

/** Refuses rows that are not what `holder` was given. */
export function requireHeld(
  database: DatabaseSync,
  holder: string,
  rows: readonly HeldRow[],
): void {
  if (rows.reduce((held, row) => held ^ rowNumber(row), 0n) !== heldBy(database, holder))
    throw new AgentMemoryRowsDamaged(
      "The rows of agents' memory do not hold what they were given.",
    );
}
