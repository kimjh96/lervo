// ADR-0826: the file a store's kept work ledger fold lives in: where it is, who may read it, its
// write-ahead log's bound, its tables, and what a refusal to open it is called. A file that is not
// a database is a projection that does not read, so it is made again (invariant 4). What the rows
// hold and how a read takes them is work-ledger-fold-rows'.
import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync, type Stats } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { isSqliteLockContention, openSqliteDatabase } from "@lervo/sqlite-connection";

import { codeOf, refused, type KeptFoldWrite } from "./kept-fold-file.js";

const FOLD_DIRECTORY = "work-ledger";
/**
 * Each code keeps its fold in a file of its own, named by its identity: a keep replaces every row
 * of a fold another code made, and so took the rows from under a read of that code. The CLI and the
 * terminal hook runtime are two bundles of one release with two identities, so the core's ledger
 * read no `called` revision after the hooks kept theirs, and called again (pli_e601212c).
 */
const FOLD_FILE = /^fold-([0-9a-f]{64})\.sqlite$/u;
/** The one file every code kept its fold in before pli_e601212c; another code's file now. */
const SHARED_FOLD_FILE = "fold.sqlite";
/** The whole-ledger file this database replaced; a keep removes it (rule_018e7ae8). */
const REPLACED_FOLD_FILE = "fold.json";
/**
 * Another code's fold file that nothing has written for this long is removed when a process opens
 * its own (rule_018e7ae8): one is left by each install. A write is the only use a file's time
 * shows, and a process that only reads writes nothing, so a file is removed only when no
 * connection holds it either (`heldOpen`).
 */
const UNUSED_FOLD_MS = 24 * 60 * 60 * 1000;
const FOLD_FILE_PARTS = ["", "-wal", "-shm"] as const;
/** The version of the tables `createTables` makes, kept in `fold_meta`. */
export const FOLD_SCHEMA = "1";
/**
 * The bytes a checkpointed write-ahead log is cut back to. A first keep writes every row in one
 * transaction, and without the cut its log would stay as large as the fold.
 */
const WAL_KEPT_BYTES = 4 * 1024 * 1024;
/** A keep waits this long for another process's keep before it is `busy`. */
const BUSY_TIMEOUT_MS = 2_000;

/** The SQLite code of a refused statement by name, or the file system's code. */
export function failureCode(error: unknown): string {
  const errcode = (error as { errcode?: unknown } | null)?.errcode;
  if (typeof errcode !== "number") return codeOf(error);
  const names: Readonly<Record<number, string>> = {
    8: "SQLITE_READONLY",
    10: "SQLITE_IOERR",
    11: "SQLITE_CORRUPT",
    13: "SQLITE_FULL",
    14: "SQLITE_CANTOPEN",
    26: "SQLITE_NOTADB",
  };
  return names[errcode & 0xff] ?? `SQLITE_${errcode & 0xff}`;
}

/** An open fold database, and whether the file at the fold's path is still the one it opened. */
export interface OpenFoldDatabase {
  readonly database: DatabaseSync;
  /**
   * False once the file or its folder was removed or replaced. SQLite keeps writing to a removed
   * file it holds open, so a keep there would say kept while no process could read it.
   */
  inPlace(): boolean;
}

/**
 * The fold's database beside the store whose events are in `dataDirectory`, made when a store
 * that may be written has none, and made again when the one there is not a database; or why
 * there is none to read.
 */
export function openFoldDatabase(
  dataDirectory: string,
  options: {
    readonly readOnly: boolean;
    /** The identity of the code that folds (`KeptFoldCode`), which names its file. */
    readonly code: string;
    readonly now: () => number;
  },
): OpenFoldDatabase | { refused: KeptFoldWrite } {
  const { readOnly } = options;
  const directory = join(dataDirectory, FOLD_DIRECTORY);
  const file = foldFileOf(options.code);
  if (file === null) return { refused: refused("no_code_identity") };
  const opened = openDatabase(directory, file, options);
  if (!(opened instanceof Error)) return placed(opened, join(directory, file));
  if (isSqliteLockContention(opened)) return { refused: refused("busy") };
  const code = failureCode(opened);
  if (readOnly || (code !== "SQLITE_NOTADB" && code !== "SQLITE_CORRUPT"))
    return { refused: refused("unwritable", { code }) };
  // A projection that does not read is folded again from the store's events (invariant 4).
  for (const suffix of FOLD_FILE_PARTS) rmSync(join(directory, file + suffix), { force: true });
  const again = openDatabase(directory, file, { ...options, readOnly: false });
  if (!(again instanceof Error)) return placed(again, join(directory, file));
  return {
    refused: isSqliteLockContention(again)
      ? refused("busy")
      : refused("unwritable", { code: failureCode(again) }),
  };
}

/** `database`, opened from `path`, with the identity of the file it opened. */
function placed(database: DatabaseSync, path: string): OpenFoldDatabase {
  const identity = fileAt(path);
  return {
    database,
    inPlace: () => {
      const now = fileAt(path);
      return (
        identity !== null && now !== null && now.dev === identity.dev && now.ino === identity.ino
      );
    },
  };
}

function fileAt(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** The name of the file the code `code` keeps its fold in; null for an identity of no known form. */
function foldFileOf(code: string): string | null {
  const name = `fold-${code.replace(/^sha256:/u, "")}.sqlite`;
  return FOLD_FILE.test(name) ? name : null;
}

/** The database `file` in `directory`, its tables made when it may be written; or what refused it. */
function openDatabase(
  directory: string,
  file: string,
  options: { readonly readOnly: boolean; readonly now: () => number },
): DatabaseSync | Error {
  const { readOnly } = options;
  let database: DatabaseSync | null = null;
  try {
    if (!readOnly) mkdirSync(directory, { recursive: true, mode: 0o700 });
    // A symbolic link is not taken for the directory.
    if (!lstatSync(directory).isDirectory())
      return Object.assign(new Error("The fold's directory is not one."), { code: "ENOTDIR" });
    const path = join(directory, file);
    database = openSqliteDatabase(path, { busyTimeoutMs: BUSY_TIMEOUT_MS, readOnly });
    if (!readOnly) {
      chmodSync(path, 0o600);
      database.exec(`PRAGMA journal_mode = WAL; PRAGMA journal_size_limit = ${WAL_KEPT_BYTES}`);
      createTables(database);
      rmSync(join(directory, REPLACED_FOLD_FILE), { force: true });
      removeUnusedFolds(directory, file, options.now());
    }
    return database;
  } catch (error) {
    database?.close();
    return error instanceof Error ? error : new Error(String(error));
  }
}

/**
 * Removes each other code's fold file, with its log and shared memory, that nothing has written for
 * `UNUSED_FOLD_MS` and no connection holds. A failed removal refuses the open, so the keep notes
 * why instead of the files growing unseen.
 */
function removeUnusedFolds(directory: string, own: string, now: number): void {
  for (const name of readdirSync(directory)) {
    if (name === own || !(name === SHARED_FOLD_FILE || FOLD_FILE.test(name))) continue;
    const written = FOLD_FILE_PARTS.map((suffix) => fileAt(join(directory, name + suffix)));
    const last = Math.max(...written.map((stat) => stat?.mtimeMs ?? 0));
    if (now - last <= UNUSED_FOLD_MS || heldOpen(join(directory, name))) continue;
    for (const suffix of FOLD_FILE_PARTS) rmSync(join(directory, name + suffix), { force: true });
  }
}

/**
 * Whether a connection holds the fold database at `path`. A connection to a database in write-ahead
 * log mode holds a shared lock on it for as long as it is open, even while idle, so the exclusive
 * lock tried here, without waiting, is refused while any process holds the file (Bora's review of
 * #1783: a long-lived core that only read its fold lost it to a hook's removal). A file that does
 * not open as a database is no fold a process reads. One that opens after this check and before
 * the removal finds its file replaced, and folds again from the store (`WorkLedgerRead`).
 */
function heldOpen(path: string): boolean {
  let probe: DatabaseSync | null = null;
  try {
    probe = openSqliteDatabase(path, { busyTimeoutMs: 0, readOnly: false });
    probe.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; ROLLBACK;");
    return false;
  } catch (error) {
    return isSqliteLockContention(error);
  } finally {
    probe?.close();
  }
}

function createTables(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS fold_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS fold_heads (
      seq INTEGER PRIMARY KEY, event_id TEXT NOT NULL, event_hash TEXT NOT NULL,
      kept_at INTEGER NOT NULL, head TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS fold_entries (
      map TEXT NOT NULL, key TEXT NOT NULL, seq INTEGER NOT NULL, position INTEGER NOT NULL,
      value TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS fold_entries_key ON fold_entries (map, key, seq);
    CREATE INDEX IF NOT EXISTS fold_entries_seq ON fold_entries (seq);
    CREATE TABLE IF NOT EXISTS fold_links (
      kind TEXT NOT NULL, target TEXT NOT NULL, item_id TEXT NOT NULL,
      PRIMARY KEY (kind, target, item_id)) WITHOUT ROWID;
  `);
}
