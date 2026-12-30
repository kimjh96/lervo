// How the store's events, and what a read learned from the texts it opened, become rows of agents'
// memory (ADR-1116), and the number that tells whether an owner still has every row it was given.
// When the rows are read, made, and brought up to the store is agent-memory-rows'.
import { createHash } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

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
/**
 * What an owner's items are held under: those whose ID proves the owner apart from those whose text
 * alone says it, because a read of one subject needs every one of the latter and one of the former.
 */
export const itemsOf = (owner: string, proven: boolean) => `${proven ? "items" : "texts"} ${owner}`;
/** What an owner's versions are held under until a recall looked at their texts. */
export const unsearchedOf = (owner: string) => `unsearched ${owner}`;
const textsOf = (owner: string) => itemsOf(owner, false);
/** What the owner rules' rows are held under. */
const RULES = "rules";

/** What a row of an item or of a version says beside its owner. */
export interface HeldRow {
  readonly itemId: string;
  readonly version: number;
  /** Null for an item that was removed. */
  readonly contentHash: string | null;
}

/** An owner rule's row; the rule set's digest is made of these. */
type RuleRow = Pick<KnowledgeItem, "itemId" | "kind" | "contentHash">;
const RULE_ROWS = "SELECT item_id AS itemId, kind, content_hash AS contentHash FROM rules";

/** Where the store is, as every reader of it needs. */
export interface KnowledgeStoreHead {
  readonly version: number;
  readonly ruleSetDigest: string;
  readonly authority: KnowledgeAuthority;
}

/** The head row: the store as the rows hold it. */
export type KeptHead = StorePlace & KnowledgeStoreHead;
/** What the head row is held under. */
export const HEAD = "head";

/** What a read that opened a text learned: whose it is, and whether its item's ID proves that. */
export interface LearnedAgentMemory {
  readonly itemId: string;
  readonly contentHash: string;
  readonly agentId: string;
  readonly provenById: boolean;
}

/** Each open file's statements by their text: adding a text runs the same few for each word. */
const statements = new WeakMap<DatabaseSync, Map<string, StatementSync>>();

export function all<T>(
  database: DatabaseSync,
  sql: string,
  ...values: (string | number | Uint8Array)[]
): T[] {
  const known = statements.get(database) ?? new Map<string, StatementSync>();
  statements.set(database, known);
  const statement = known.get(sql) ?? database.prepare(sql);
  known.set(sql, statement);
  return statement.all(...values) as T[];
}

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
    this.#addVersion = database.prepare("INSERT OR REPLACE INTO versions VALUES (?, ?, ?, ?, 0)");
    this.#addRequest = database.prepare("INSERT OR IGNORE INTO requests VALUES (?)");
    this.#addRule = database.prepare("INSERT OR REPLACE INTO rules VALUES (?, ?, ?)");
    this.#removeRule = database.prepare("DELETE FROM rules WHERE item_id = ?");
  }

  #holds(holder: string): bigint {
    return this.#held.get(holder) ?? heldBy(this.#database, holder);
  }

  /** Counts a row in or out of what is held; the same call twice changes nothing. */
  #toggle(holder: string, row: HeldRow | RuleRow): void {
    this.#held.set(holder, this.#holds(holder) ^ rowNumber(row));
  }

  request(requestId: string): boolean {
    return this.#addRequest.run(requestId).changes === 1;
  }

  rule(item: Pick<KnowledgeItem, "itemId" | "kind"> & { contentHash: string | null }): void {
    const { itemId, kind, contentHash } = item;
    const [known] = all<RuleRow>(this.#database, `${RULE_ROWS} WHERE item_id = ?`, itemId);
    if (known !== undefined) this.#toggle(RULES, known);
    if (contentHash !== null && ownerKnowledgeKind(kind)) {
      this.#addRule.run(itemId, kind, contentHash);
      this.#toggle(RULES, { itemId, kind, contentHash });
    } else if (known === undefined) return;
    else this.#removeRule.run(itemId);
    this.#rulesChanged = true;
  }

  /** A new version, whose text is its item's owner's only where the item's ID proves that owner. */
  memoryVersion(itemId: string, version: number, contentHash: string | null): void {
    const known = this.#database
      .prepare(
        "SELECT owner, proven, version, content_hash AS contentHash FROM items WHERE item_id = ?",
      )
      .get(itemId) as (Omit<HeldRow, "itemId"> & { owner: string; proven: number }) | undefined;
    const proven = known?.proven === 1;
    const owner = proven ? known.owner : UNKNOWN_OWNER;
    const row = { itemId, version, contentHash };
    if (known !== undefined) {
      const replaced = { itemId, version: known.version, contentHash: known.contentHash };
      this.#toggle(itemsOf(known.owner, proven), replaced);
    }
    // No contract says one version changes an item once; the last change of it stands.
    for (const same of this.#versions("item_id = ? AND version = ?", itemId, version))
      if (same.searched === 0) this.#toggle(unsearchedOf(same.owner), same);
    this.#toggle(itemsOf(owner, proven), row);
    this.#toggle(unsearchedOf(owner), row);
    this.#setItem.run(itemId, owner, contentHash, version);
    this.#addVersion.run(itemId, version, contentHash, owner);
  }

  /** The agent of an item, which its ID proves, so it never changes, nor does that of a version. */
  itemOwner(itemId: string, owner: string): void {
    this.#giveItems(owner, itemsOf(owner, true), "item_id = ? AND proven = 0", itemId);
    this.#giveVersions(owner, "item_id = ?", itemId);
    this.#database.prepare("UPDATE items SET proven = 1 WHERE item_id = ?").run(itemId);
  }

  /** The agent of a text: of the versions that hold it, and of its item while it is the current one. */
  textOwner(itemId: string, contentHash: string, owner: string): void {
    const which = "item_id = ? AND content_hash = ? AND owner = ?";
    const values = [itemId, contentHash, UNKNOWN_OWNER];
    this.#giveItems(owner, textsOf(owner), which, ...values);
    this.#giveVersions(owner, which, ...values);
  }

  /** The version's text need not be opened again to search it. */
  searched(itemId: string, version: number): void {
    const which = "item_id = ? AND version = ? AND searched = 0";
    for (const row of this.#versions(which, itemId, version))
      this.#toggle(unsearchedOf(row.owner), row);
    this.#database.prepare(`UPDATE versions SET searched = 1 WHERE ${which}`).run(itemId, version);
  }

  #versions(which: string, ...values: (string | number)[]) {
    return all<HeldRow & { owner: string; searched: number }>(
      this.#database,
      `SELECT item_id AS itemId, version, content_hash AS contentHash, owner, searched
       FROM versions WHERE ${which}`,
      ...values,
    );
  }

  /** Gives the versions `which` names to `owner`. */
  #giveVersions(owner: string, which: string, ...values: string[]): void {
    for (const row of this.#versions(which, ...values)) {
      if (row.searched === 1) continue;
      this.#toggle(unsearchedOf(row.owner), row);
      this.#toggle(unsearchedOf(owner), row);
    }
    this.#database.prepare(`UPDATE versions SET owner = ? WHERE ${which}`).run(owner, ...values);
  }

  /** Gives the items `which` names, which only a text said were an agent's, to `owner` under `to`. */
  #giveItems(owner: string, to: string, which: string, ...values: string[]): void {
    const rows = all<HeldRow & { owner: string }>(
      this.#database,
      `SELECT item_id AS itemId, version, content_hash AS contentHash, owner FROM items
       WHERE ${which}`,
      ...values,
    );
    for (const row of rows) {
      this.#toggle(textsOf(row.owner), row);
      this.#toggle(to, row);
    }
    this.#database.prepare(`UPDATE items SET owner = ? WHERE ${which}`).run(owner, ...values);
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
    if (this.#rulesChanged) {
      const rules = all<RuleRow>(this.#database, RULE_ROWS);
      requireNumber(rules, this.#holds(RULES));
      this.#head = { ...this.#head, ruleSetDigest: knowledgeRuleSetDigest(rules) };
    }
    const { version, ruleSetDigest, authority } = this.#head;
    this.#database
      .prepare("INSERT OR REPLACE INTO head VALUES (1, ?, ?, ?, ?, ?)")
      .run(place.seq, place.eventHash, version, ruleSetDigest, authority);
    // The head the draft began from may name its own place, so the new one is said last.
    this.#held.set(HEAD, rowNumber({ ...this.#head, ...place }));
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
/** The fields of a row that its number covers, which is all it says beside its owner. */
const NUMBERED = [
  "itemId",
  "kind",
  "seq",
  "eventHash",
  "version",
  "contentHash",
  "ruleSetDigest",
  "authority",
] as const;
const rowNumber = (row: HeldRow | RuleRow | KeptHead): bigint => {
  const said = row as Partial<Record<(typeof NUMBERED)[number], unknown>>;
  const digest = createHash("sha256")
    .update(JSON.stringify(NUMBERED.map((field) => said[field] ?? null)))
    .digest("hex");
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

function requireNumber(rows: readonly (HeldRow | RuleRow | KeptHead)[], held: bigint): void {
  if (rows.reduce((number, row) => number ^ rowNumber(row), 0n) !== held)
    throw new AgentMemoryRowsDamaged(
      "The rows of agents' memory do not hold what they were given.",
    );
}

/** Refuses rows that are not what `holder` was given. */
export function requireHeld(
  database: DatabaseSync,
  holder: string,
  rows: readonly (HeldRow | KeptHead)[],
): void {
  requireNumber(rows, heldBy(database, holder));
}
