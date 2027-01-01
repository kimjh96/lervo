// ADR-1217: a small owner-only SQLite database of texts by name, for state that hooks change many
// times a minute. A file replaced for each change is an event for the file event service of macOS
// at every close; a database that a serving process keeps open writes its log and closes nothing.
import { AsyncLocalStorage } from "node:async_hooks";
import { renameSync, rmSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

import {
  createPrivateSqliteFile,
  isSqliteLockContention,
  isSqliteUnusableFile,
  openSqliteDatabase,
  restrictSqliteFileToOwner,
} from "@lervo/sqlite-connection";

/** One kept text. `changedAt` is milliseconds since the epoch. */
export interface SessionRecordRow {
  readonly name: string;
  /** Rows of one kind are bounded together. */
  readonly kind: string;
  readonly content: string;
  readonly changedAt: number;
}

/** The rows of one open database, inside the transaction of the use they are handed to. */
export interface SessionRecords {
  read(name: string): SessionRecordRow | null;
  /** The rows changed at or after `since`, the longest ago first. */
  since(since: number): SessionRecordRow[];
  /** The names that begin with `prefix`. */
  names(prefix: string): string[];
  write(row: SessionRecordRow): void;
  /**
   * Past `maximum` rows of a kind, the least recently changed go until `rest` are left; of those
   * changed at one time, the first made. The row named `written` stays whatever its time says: a
   * clock set back leaves the row written now older than all others.
   */
  bound(kind: string, limits: { maximum: number; rest: number }, written: string): void;
}

export interface SessionRecordDatabase {
  /** The file, in a directory that is there and that the caller checked. */
  readonly path: string;
  /**
   * What becomes of a file that holds no usable database. `replace` moves it aside and starts
   * empty, for state that is safe to lose; `refuse` throws at each use and leaves it.
   */
  readonly unusable: "replace" | "refuse";
}

/** The database's name ends with its format, so an older and a newer release never share a file. */
export const SESSION_RECORD_DATABASE_SUFFIX = "-v1.sqlite";
/** Where an unusable database goes; the next one takes its place, so at most one is kept. */
const UNUSABLE_SUFFIX = ".unusable";
/** What SQLite keeps beside a database. */
const COMPANION_SUFFIXES = ["-wal", "-shm"] as const;
const MADE = 1;
/** How long one try for a lock may block the process; between two tries other work runs. */
const BLOCKED_MS = 20;
const BETWEEN_TRIES_MS = 5;

const MAKE = `CREATE TABLE records (
  name TEXT PRIMARY KEY, kind TEXT NOT NULL, changed_at INTEGER NOT NULL, content TEXT NOT NULL
) STRICT;
CREATE INDEX records_by_change ON records (kind, changed_at);
PRAGMA user_version = ${MADE};`;
const COLUMNS = "name, kind, changed_at AS changedAt, content";

interface OpenDatabase {
  readonly connection: DatabaseSync;
  /** The file that was opened; another may stand at the path since. */
  readonly file: string;
}

const fileAt = (path: string): string | null => {
  const found = statSync(path, { bigint: true, throwIfNoEntry: false });
  return found === undefined ? null : `${found.dev}:${found.ino}`;
};

function recordsOf(connection: DatabaseSync): SessionRecords {
  const rows = (sql: string, ...values: (string | number)[]) =>
    connection.prepare(sql).all(...values) as unknown as SessionRecordRow[];
  return {
    read: (name) => rows(`SELECT ${COLUMNS} FROM records WHERE name = ?`, name)[0] ?? null,
    since: (since) =>
      rows(`SELECT ${COLUMNS} FROM records WHERE changed_at >= ? ORDER BY changed_at`, since),
    names: (prefix) =>
      rows(
        "SELECT name FROM records WHERE substr(name, 1, ?) = ? ORDER BY name",
        prefix.length,
        prefix,
      ).map(({ name }) => name),
    write: ({ name, kind, content, changedAt }) => {
      connection
        .prepare(
          `INSERT INTO records (name, kind, changed_at, content) VALUES (?, ?, ?, ?)
           ON CONFLICT (name) DO UPDATE SET changed_at = excluded.changed_at, content = excluded.content`,
        )
        .run(name, kind, changedAt, content);
    },
    bound: (kind, { maximum, rest }, written) => {
      const [{ held }] = rows(
        "SELECT count(*) AS held FROM records WHERE kind = ?",
        kind,
      ) as unknown as [{ held: number }];
      if (held <= maximum) return;
      connection
        .prepare(
          `DELETE FROM records WHERE name IN
           (SELECT name FROM records WHERE kind = ? AND name <> ? ORDER BY changed_at, rowid LIMIT ?)`,
        )
        .run(kind, written, held - rest);
    },
  };
}

function inTransaction<T>(
  connection: DatabaseSync,
  begin: "BEGIN" | "BEGIN IMMEDIATE",
  run: () => T,
): T {
  connection.exec(begin);
  try {
    const result = run();
    connection.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      connection.exec("ROLLBACK");
    } catch {
      // SQLite ended the transaction itself, as it does on a full disk; `error` says why.
    }
    throw error;
  }
}

const madeAlready = (connection: DatabaseSync) =>
  (connection.prepare("PRAGMA user_version").get() as { user_version: number }).user_version ===
  MADE;

function open({ path }: SessionRecordDatabase): OpenDatabase {
  createPrivateSqliteFile(path);
  restrictSqliteFileToOwner(path);
  // Looked at before the open: a file that takes its place meanwhile is another one (ADR-1212).
  const file = fileAt(path) ?? "";
  const connection = openSqliteDatabase(path, { busyTimeoutMs: BLOCKED_MS });
  try {
    // A commit is safe from a killed process. A power loss may take the last ones, never part of one.
    connection.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    if (!madeAlready(connection))
      inTransaction(connection, "BEGIN IMMEDIATE", () => {
        if (!madeAlready(connection)) connection.exec(MAKE);
      });
    return { connection, file };
  } catch (error) {
    connection.close();
    throw error;
  }
}

/** Moves the file away unless another stands there by now, as one that another process made. */
function moveAside(path: string, unusable: string | null): void {
  if (unusable === null || fileAt(path) !== unusable) return;
  for (const suffix of COMPANION_SUFFIXES) rmSync(`${path}${suffix}`, { force: true });
  renameSync(path, `${path}${UNUSABLE_SUFFIX}`);
}

/** The databases a serving process holds open from one use to the next. */
export interface SessionRecordKeeper {
  /** The open database at a path, or what `start` opens; kept until it is given back. */
  hold(path: string, start: () => OpenDatabase): OpenDatabase;
  close(): void;
}

/** Databases held at once: two for each of four projects. */
const MAXIMUM_HELD = 8;

/**
 * Holds databases open for a process that serves many hooks. A use is synchronous, so none is ever
 * in use when it is closed here. A database whose file was replaced or removed is opened anew.
 */
export function keepSessionRecords(): SessionRecordKeeper {
  /** In the order of their last use, the longest ago first. */
  const held = new Map<string, OpenDatabase>();
  const drop = (path: string) => {
    const found = held.get(path);
    held.delete(path);
    found?.connection.close();
  };
  return {
    hold: (path, start) => {
      const found = held.get(path);
      if (found !== undefined && found.file !== fileAt(path)) drop(path);
      const database = held.get(path) ?? start();
      held.delete(path);
      held.set(path, database);
      for (const oldest of held.keys()) {
        if (held.size <= MAXIMUM_HELD) break;
        drop(oldest);
      }
      return database;
    },
    close: () => [...held.keys()].forEach(drop),
  };
}

const keeperOfRun = new AsyncLocalStorage<SessionRecordKeeper>();

/** Runs a hook, and all it starts, with the databases `keeper` holds open between hooks. */
export function withKeptSessionRecords<T>(keeper: SessionRecordKeeper, run: () => T): T {
  return keeperOfRun.run(keeper, run);
}

/** One use in one transaction; a process that keeps no database opens and closes it. */
function useOnce<T>(
  database: SessionRecordDatabase,
  begin: "BEGIN" | "BEGIN IMMEDIATE",
  use: (records: SessionRecords) => T,
): T {
  const keeper = keeperOfRun.getStore();
  const start = () => open(database);
  const { connection } = keeper?.hold(database.path, start) ?? start();
  try {
    return inTransaction(connection, begin, () => use(recordsOf(connection)));
  } finally {
    if (keeper === undefined) connection.close();
  }
}

/** One use; an unusable database that may be replaced is moved aside, and the use made once more. */
function useReplacing<T>(
  database: SessionRecordDatabase,
  begin: "BEGIN" | "BEGIN IMMEDIATE",
  use: (records: SessionRecords) => T,
): T {
  const before = fileAt(database.path);
  try {
    return useOnce(database, begin, use);
  } catch (error) {
    if (database.unusable === "refuse" || !isSqliteUnusableFile(error)) throw error;
    moveAside(database.path, before);
    return useOnce(database, begin, use);
  }
}

/**
 * Reads, or with `write` also changes, the records in one transaction: what `use` reads is what it
 * changes, whatever another process writes meanwhile. Another writer is waited for as many times as
 * fit into `waitMs`, while other work of this process runs; then this throws and nothing was written. `use` may run
 * again after such a wait, so it changes only the records.
 */
export async function useSessionRecords<T>(
  database: SessionRecordDatabase,
  { write, waitMs }: { write: boolean; waitMs: number },
  use: (records: SessionRecords) => T,
): Promise<T> {
  let waits = Math.floor(waitMs / (BLOCKED_MS + BETWEEN_TRIES_MS));
  for (;;) {
    try {
      return useReplacing(database, write ? "BEGIN IMMEDIATE" : "BEGIN", use);
    } catch (error) {
      if (!isSqliteLockContention(error) || waits <= 0) throw error;
    }
    waits -= 1;
    await delay(BETWEEN_TRIES_MS);
  }
}
