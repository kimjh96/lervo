// ADR-0826: a store's work ledger fold kept as rows read by key, in a database beside the store, so
// a process starts a work command from the newest kept head without reading every record ever
// made, and a keep writes only what changed since. The database is a rebuildable projection of the
// store (invariant 4): a missing, foreign, or unreadable one is folded again from the store's
// events. This module owns what the rows hold and how a read takes them; the file they live in is
// work-ledger-fold-database's, and when a fold is kept is work-ledger-read's.
import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  workLedgerChanges,
  workLedgerOver,
  type KeptLedgerRows,
  type KeptMapRows,
  type KeptRow,
  type WorkLedger,
} from "@lervo/repository-knowledge";
import { isSqliteLockContention } from "@lervo/sqlite-connection";

import {
  refused,
  refuseFlattened,
  type KeptFoldCode,
  type KeptFoldWrite,
} from "./kept-fold-file.js";
import {
  failureCode,
  FOLD_SCHEMA,
  openFoldDatabase,
  type OpenFoldDatabase,
} from "./work-ledger-fold-database.js";
import { sqliteRow, sqliteRows } from "./sqlite-row.js";

/**
 * How long a head stays readable once a newer one is kept, and so how long a read may look up rows
 * at the head it adopted: past it, the rows only that head needed may be pruned.
 */
export const KEPT_HEAD_READABLE_MS = 60 * 60 * 1000;
/** The rows a read keeps of each map once looked up, so repeated lookups of one key read it once. */
const ROWS_REMEMBERED = 4096;
/**
 * Keys are read back as their stored bytes: node:sqlite on Node 22.13, the oldest Node Lervo runs
 * on, ends a text column at its first NUL, and some keys join their parts with one, as reached's
 * agent and workspace do.
 */
const KEY_TEXT = new TextDecoder("utf-8", { fatal: true });

/** The work event a kept head folds to, named by its ID and hash. */
export interface KeptWorkHead {
  readonly seq: number;
  readonly eventId: string;
  readonly eventHash: string;
}

/** A lookup past `KEPT_HEAD_READABLE_MS` after its head was adopted, whose rows may be gone. */
export class WorkLedgerFoldPrunedError extends Error {
  readonly code = "work_ledger_fold_pruned";
  constructor(seq: number) {
    super(`The work ledger fold at ${seq} was read past the time its rows are kept.`);
    this.name = "WorkLedgerFoldPrunedError";
  }
}

/**
 * What a keep came to. `moved`: another process kept a head this ledger was not read from, so
 * the caller reads from that head and keeps again only if it is still behind.
 */
export type KeptRowsWrite = KeptFoldWrite | "moved";

interface HeadMap {
  readonly size: number;
  readonly nextPosition: number;
  readonly members: Readonly<Record<string, readonly string[]>>;
}

interface HeadContent {
  readonly changes: number;
  readonly maps: Readonly<Record<string, HeadMap>>;
}

function encodeValue(value: unknown): string {
  return JSON.stringify(value, refuseFlattened);
}

/** A key or item ID selected as `CAST(... AS BLOB)`, whole. */
function keyOf(column: unknown): string {
  if (column instanceof Uint8Array) return KEY_TEXT.decode(column);
  throw new TypeError("A kept work ledger key was not read as bytes.");
}

/** The rows of the store's work ledger fold, open for this process. */
export class WorkLedgerFoldRows {
  private readonly lookup: StatementSync;
  private readonly allRows: StatementSync;
  private readonly links: StatementSync;
  private readonly linksFrom: StatementSync;

  private constructor(
    private readonly file: OpenFoldDatabase,
    private readonly code: string,
    private readonly superseded: boolean,
    private readonly now: () => number,
    /** Whether these rows were opened for reading only, so no keep may write them. */
    readonly readOnly: boolean,
  ) {
    const database = file.database;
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
  }

  /**
   * The fold's database beside the store whose events are in `dataDirectory`, made when a store
   * that may be written has none, and made again when the one there is not a database; or why
   * there is none to read.
   */
  static open(
    dataDirectory: string,
    options: {
      readonly readOnly: boolean;
      readonly now: () => number;
      /** The code that folds; its rows are in a file of its own (pli_e601212c). */
      readonly code: KeptFoldCode | null;
    },
  ): WorkLedgerFoldRows | KeptFoldWrite {
    const known = options.code;
    if (known === null) return refused("no_code_identity");
    const opened = openFoldDatabase(dataDirectory, {
      readOnly: options.readOnly,
      code: known.code,
      now: options.now,
    });
    if ("refused" in opened) return opened.refused;
    return new WorkLedgerFoldRows(
      opened,
      known.code,
      known.superseded,
      options.now,
      options.readOnly,
    );
  }

  /** Whether the file at the fold's path is still the one these rows read and keep. */
  inPlace(): boolean {
    return this.file.inPlace();
  }

  close(): void {
    this.database.close();
  }

  private get database(): DatabaseSync {
    return this.file.database;
  }

  /** The newest head this code kept, or `null` when there is none it can read. */
  newest(): KeptWorkHead | null {
    if (!this.readable()) return null;
    const row = sqliteRow(
      this.database
        .prepare("SELECT seq, event_id, event_hash FROM fold_heads ORDER BY seq DESC LIMIT 1")
        .get(),
    );
    if (row === undefined) return null;
    return {
      seq: Number(row.seq),
      eventId: String(row.event_id),
      eventHash: String(row.event_hash),
    };
  }

  /** The ledger at `head`, read by key from its rows until `KEPT_HEAD_READABLE_MS` after now. */
  ledgerAt(head: KeptWorkHead): WorkLedger | null {
    const row = sqliteRow(
      this.database.prepare("SELECT head FROM fold_heads WHERE seq = ?").get(head.seq),
    );
    if (row === undefined) return null;
    const content = JSON.parse(String(row.head)) as HeadContent;
    const adoptedAt = this.now();
    const readable = (): void => {
      if (this.now() - adoptedAt > KEPT_HEAD_READABLE_MS)
        throw new WorkLedgerFoldPrunedError(head.seq);
    };
    const rows: KeptLedgerRows = {
      changes: content.changes,
      map: (name) => this.mapAt(name, head.seq, content.maps[name], readable),
    };
    return workLedgerOver(rows);
  }

  /**
   * Keeps `ledger`, read from `base` and folded to `at`: its changes since `base`, in one
   * transaction that also prunes what no readable head needs. A ledger folded without a head
   * replaces the rows, unless another process kept a head on the store's chain (`onChain`) since.
   */
  keep(
    ledger: WorkLedger,
    base: KeptWorkHead | null,
    at: KeptWorkHead,
    onChain: (head: KeptWorkHead) => boolean,
  ): KeptRowsWrite {
    if (this.superseded) return "superseded";
    let changes: ReturnType<typeof workLedgerChanges>;
    let encoded: { map: string; key: string; position: number; value: string | null }[];
    try {
      changes = workLedgerChanges(ledger);
      encoded = changes.maps.flatMap(({ name, changed }) =>
        changed.map(({ key, position, value, removed }) => ({
          map: name,
          key,
          position,
          value: removed ? null : encodeValue(value),
        })),
      );
    } catch {
      return refused("unencodable");
    }
    const head: HeadContent = {
      changes: changes.changes,
      maps: Object.fromEntries(
        changes.maps.map(({ name, size, nextPosition, members }) => [
          name,
          { size, nextPosition, members },
        ]),
      ),
    };
    try {
      this.database.exec("BEGIN IMMEDIATE");
    } catch (error) {
      if (isSqliteLockContention(error)) return refused("busy");
      return refused("unwritable", { code: failureCode(error) });
    }
    try {
      const newest = this.newest();
      const moved = base === null ? newest !== null && onChain(newest) : newest?.seq !== base.seq;
      if (moved) {
        this.database.exec("ROLLBACK");
        return "moved";
      }
      if (base === null) this.clear();
      const entry = this.database.prepare(
        "INSERT OR REPLACE INTO fold_entries (map, key, seq, position, value) VALUES (?, ?, ?, ?, ?)",
      );
      for (const { map, key, position, value } of encoded)
        entry.run(map, key, at.seq, position, value);
      const link = this.database.prepare(
        "INSERT OR IGNORE INTO fold_links (kind, target, item_id) VALUES (?, ?, ?)",
      );
      for (const { name, links } of changes.maps)
        for (const { link: kind, target, key } of links) link.run(`${name}:${kind}`, target, key);
      this.database
        .prepare(
          "INSERT INTO fold_heads (seq, event_id, event_hash, kept_at, head) VALUES (?, ?, ?, ?, ?)",
        )
        .run(at.seq, at.eventId, at.eventHash, this.now(), JSON.stringify(head));
      this.prune();
      this.database.exec("COMMIT");
      return "kept";
    } catch (error) {
      this.rollBack();
      if (isSqliteLockContention(error)) return refused("busy");
      return refused("unwritable", { code: failureCode(error) });
    }
  }

  /**
   * Ends a failed keep's transaction, which SQLite may already have ended (SQLITE_FULL). Node 22.13
   * has no `isTransaction`, so only that one answer is taken for done; the keep's own failure is
   * what its caller is told.
   */
  private rollBack(): void {
    try {
      this.database.exec("ROLLBACK");
    } catch (error) {
      if (!/no transaction is active/u.test(String((error as Error | null)?.message))) throw error;
    }
  }

  /** Whether the database holds a fold of this schema that this code made. */
  private readable(): boolean {
    const rows = sqliteRows(this.database.prepare("SELECT name, value FROM fold_meta").all());
    const meta = new Map(rows.map(({ name, value }) => [String(name), String(value)]));
    return meta.get("schema") === FOLD_SCHEMA && meta.get("code") === this.code;
  }

  /** Empties the database for a fold folded without a kept head, made by this code. */
  private clear(): void {
    for (const table of ["fold_entries", "fold_links", "fold_heads", "fold_meta"])
      this.database.exec(`DELETE FROM ${table}`);
    const meta = this.database.prepare("INSERT INTO fold_meta (name, value) VALUES (?, ?)");
    meta.run("schema", FOLD_SCHEMA);
    meta.run("code", this.code);
    meta.run("pruned_to", "0");
  }

  /**
   * Removes every head but the newest once a newer head has been kept for `KEPT_HEAD_READABLE_MS`,
   * then every row a newer row at or below the oldest head left replaces, and every removal there.
   * It reads only the rows kept since it last ran.
   */
  private prune(): void {
    const heads = sqliteRows(
      this.database.prepare("SELECT seq, kept_at FROM fold_heads ORDER BY seq").all(),
    );
    const removeHead = this.database.prepare("DELETE FROM fold_heads WHERE seq = ?");
    const before = this.now() - KEPT_HEAD_READABLE_MS;
    let oldest = Number(heads.at(-1)!.seq);
    for (let at = heads.length - 2; at >= 0; at -= 1) {
      if (Number(heads[at + 1]!.kept_at) < before) removeHead.run(Number(heads[at]!.seq));
      else oldest = Number(heads[at]!.seq);
    }
    const prunedTo = Number(
      sqliteRow(this.database.prepare("SELECT value FROM fold_meta WHERE name = 'pruned_to'").get())
        ?.value ?? 0,
    );
    if (oldest <= prunedTo) return;
    const replacing = sqliteRows(
      this.database
        .prepare(
          "SELECT map, CAST(key AS BLOB) AS key, max(seq) AS seq FROM fold_entries WHERE seq > ? AND seq <= ? GROUP BY map, key",
        )
        .all(prunedTo, oldest),
    );
    const older = this.database.prepare(
      "DELETE FROM fold_entries WHERE map = ? AND key = ? AND (seq < ? OR (seq = ? AND value IS NULL))",
    );
    for (const { map, key, seq } of replacing)
      older.run(String(map), keyOf(key), Number(seq), Number(seq));
    this.database
      .prepare("UPDATE fold_meta SET value = ? WHERE name = 'pruned_to'")
      .run(String(oldest));
  }

  private mapAt(
    name: string,
    seq: number,
    head: HeadMap | undefined,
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
            key: keyOf(key),
            value: JSON.parse(String(value)) as unknown,
            position: Number(position),
          }))
          .toSorted((a, b) => a.position - b.position);
      },
      members: (index) => head.members[index] ?? [],
      linked: (link, target) => {
        readable();
        return sqliteRows(this.links.all(`${name}:${link}`, target)).map(({ item_id }) =>
          keyOf(item_id),
        );
      },
      linkedFrom: (link, from) => {
        readable();
        return sqliteRows(this.linksFrom.all(`${name}:${link}`, from)).map(({ item_id }) =>
          keyOf(item_id),
        );
      },
    };
  }
}
