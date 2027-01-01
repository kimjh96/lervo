// How a read takes the rows of a kept work ledger fold at one head (ADR-0826): one row by its key,
// the keys that begin alike, the keys that name a target, or a whole map. Which heads there are and
// what a keep writes is work-ledger-fold-rows'.
import type { DatabaseSync, StatementSync } from "node:sqlite";

import type { KeptMapRows, KeptRow } from "@lervo/repository-knowledge";

import { sqliteRow, sqliteRows } from "./sqlite-row.js";

/** The rows a read keeps of each map once looked up, so repeated lookups of one key read it once. */
const ROWS_REMEMBERED = 4096;
/**
 * Keys are read back as their stored bytes: node:sqlite on Node 22.13, the oldest Node Lervo runs
 * on, ends a text column at its first NUL, and some keys join their parts with one, as reached's
 * agent and workspace do.
 */
const KEY_TEXT = new TextDecoder("utf-8", { fatal: true });

/** Sorts after every character a key can hold next, so a range up to it is the keys of a prefix. */
const LAST_CHARACTER = "\u{10FFFF}";

/** What a kept head holds of one map beside its rows. */
export interface FoldHeadMap {
  readonly size: number;
  readonly nextPosition: number;
  readonly members: Readonly<Record<string, readonly string[]>>;
}

/** A key or item ID selected as `CAST(... AS BLOB)`, whole. */
export function foldKeyOf(column: unknown): string {
  if (column instanceof Uint8Array) return KEY_TEXT.decode(column);
  throw new TypeError("A kept work ledger key was not read as bytes.");
}

/** The statements that read a fold's rows, prepared once for an open database. */
export class WorkLedgerFoldReads {
  private readonly lookup: StatementSync;
  private readonly allRows: StatementSync;
  private readonly links: StatementSync;
  private readonly linksFrom: StatementSync;
  private readonly keysWithin: StatementSync;

  constructor(database: DatabaseSync) {
    this.lookup = database.prepare(
      "SELECT value, position FROM fold_entries WHERE map = ? AND key = ? AND seq <= ? ORDER BY seq DESC LIMIT 1",
    );
    this.allRows = database.prepare(
      "SELECT CAST(key AS BLOB) AS key, value, position, max(seq) AS seq FROM fold_entries WHERE map = ? AND seq <= ? GROUP BY key",
    );
    this.links = database.prepare(
      "SELECT CAST(item_id AS BLOB) AS item_id FROM fold_links WHERE kind = ? AND target = ?",
    );
    this.linksFrom = database.prepare(
      "SELECT CAST(item_id AS BLOB) AS item_id FROM fold_links WHERE kind = ? AND target >= ? ORDER BY target",
    );
    this.keysWithin = database.prepare(
      "SELECT DISTINCT CAST(key AS BLOB) AS key FROM fold_entries WHERE map = ? AND key >= ? AND key < ?",
    );
  }

  /** Map `name` as it stood at the head kept at `seq`; `readable` throws once its rows may be gone. */
  mapAt(
    name: string,
    seq: number,
    head: FoldHeadMap | undefined,
    readable: () => void,
  ): KeptMapRows<unknown> {
    if (head === undefined) throw new TypeError(`The kept head at ${seq} has no ${name}.`);
    const remembered = new Map<string, KeptRow<unknown> | null>();
    return {
      size: head.size,
      nextPosition: head.nextPosition,
      get: (key) => {
        readable();
        const known = remembered.get(key);
        if (known !== undefined) return known ?? undefined;
        const row = sqliteRow(this.lookup.get(name, key, seq));
        const found =
          row === undefined || row.value === null
            ? null
            : {
                key,
                value: JSON.parse(String(row.value)) as unknown,
                position: Number(row.position),
              };
        if (remembered.size >= ROWS_REMEMBERED) remembered.clear();
        remembered.set(key, found);
        return found ?? undefined;
      },
      rows: () => {
        readable();
        return sqliteRows(this.allRows.all(name, seq))
          .filter(({ value }) => value !== null)
          .map(({ key, value, position }) => ({
            key: foldKeyOf(key),
            value: JSON.parse(String(value)) as unknown,
            position: Number(position),
          }))
          .toSorted((a, b) => a.position - b.position);
      },
      members: (index) => head.members[index] ?? [],
      linked: (link, target) => {
        readable();
        return sqliteRows(this.links.all(`${name}:${link}`, target)).map(({ item_id }) =>
          foldKeyOf(item_id),
        );
      },
      linkedFrom: (link, from) => {
        readable();
        return sqliteRows(this.linksFrom.all(`${name}:${link}`, from)).map(({ item_id }) =>
          foldKeyOf(item_id),
        );
      },
      prefixed: (prefix) => {
        readable();
        return sqliteRows(this.keysWithin.all(name, prefix, `${prefix}${LAST_CHARACTER}`)).map(
          ({ key }) => foldKeyOf(key),
        );
      },
    };
  }
}
