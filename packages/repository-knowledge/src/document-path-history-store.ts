/**
 * Every path the history of one commit ever held, as earlier observations read it: a private
 * database beside the suspicion store that Git can rebuild (ADR-1152). A question reads only the
 * paths it names, and a step writes only the paths it found, however long the history is.
 */

import { mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import {
  createPrivateSqliteFile,
  isSqliteUnusableFile,
  openSqliteDatabase,
  OWNER_ONLY_DIRECTORY_MODE,
  restrictSqliteFileToOwner,
  SQLITE_BUSY_TIMEOUT_MS,
} from "@lervo/sqlite-connection";

import { DOCUMENT_FRESHNESS_SUSPICION_ROOT } from "./document-freshness-suspicion-files.js";
import { integer, optionalText, type Row } from "./relation-web-store-rows.js";

const DATABASE_PATH = `${DOCUMENT_FRESHNESS_SUSPICION_ROOT}/path-history.sqlite`;
const FILE_SUFFIXES = ["", "-journal", "-wal", "-shm"];
const SCHEMA_VERSION = 1;

/** `read_to` has one row: the commit that every path in `held_path` was read up to, null for none. */
const SCHEMA = `
  DROP TABLE IF EXISTS held_path;
  DROP TABLE IF EXISTS read_to;
  CREATE TABLE held_path(path TEXT PRIMARY KEY) WITHOUT ROWID;
  CREATE TABLE read_to("commit" TEXT);
  INSERT INTO read_to VALUES (NULL);
  PRAGMA user_version = ${SCHEMA_VERSION};
`;

/**
 * Whether a path itself, or a file in a folder of that name, was held: "0" is the character after
 * "/". One statement also tells the commit it was asked at, so no other process comes between. The
 * path is given three times, because Node 22 binds no numbered parameter.
 */
const HELD = `
  SELECT (SELECT "commit" FROM read_to) AS "commit", EXISTS (
    SELECT 1 FROM held_path WHERE path = ? OR (path > ? || '/' AND path < ? || '0')
  ) AS held
`;

export interface PathHistoryStore {
  /** The commit whose history was read, or null when none was. */
  readTo(): string | null;
  /** Forgets all of it, for a history that it is no part of. */
  clear(): void;
  /**
   * Adds what the commits after `from`, where the kept history ends, up to `to` added. It adds
   * nothing and answers false when another process moved the history on meanwhile.
   */
  add(from: string | null, to: string, paths: Iterable<string>): boolean;
  /**
   * Which of `asked` a commit up to `at` held, as a file or as a folder with one in it; null when
   * another process moved the kept history from `at`, so that it answers for other commits.
   */
  heldAt(at: string | null, asked: readonly string[]): string[] | null;
  close(): void;
}

function transaction<Result>(database: DatabaseSync, write: () => Result): Result {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = write();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      database.exec("ROLLBACK");
    } catch {
      // SQLite ended the transaction itself, as it does on a full disk; `error` says why.
    }
    throw error;
  }
}

/** Opens the file; tables that another version of Lervo wrote are made anew. */
function openDatabase(path: string): DatabaseSync {
  createPrivateSqliteFile(path);
  restrictSqliteFileToOwner(path);
  const database = openSqliteDatabase(path, { busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS });
  const version = () =>
    integer(database.prepare("PRAGMA user_version").get() as Row, "user_version");
  try {
    if (version() !== SCHEMA_VERSION)
      transaction(database, () => {
        // Another process may have made them while this one waited.
        if (version() !== SCHEMA_VERSION) database.exec(SCHEMA);
      });
    database.prepare("SELECT count(*) FROM read_to").get();
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

export function openPathHistoryStore(root: string): PathHistoryStore {
  const path = resolve(root, DATABASE_PATH);
  mkdirSync(dirname(path), { recursive: true, mode: OWNER_ONLY_DIRECTORY_MODE });
  let database: DatabaseSync;
  try {
    database = openDatabase(path);
  } catch (error) {
    if (!isSqliteUnusableFile(error)) throw error;
    // Git holds everything the damaged file held.
    for (const suffix of FILE_SUFFIXES) rmSync(`${path}${suffix}`, { force: true });
    database = openDatabase(path);
  }
  const readTo = () =>
    optionalText(database.prepare('SELECT "commit" FROM read_to').get() as Row, "commit");
  const held = database.prepare(HELD);
  return {
    readTo,
    clear: () =>
      transaction(database, () =>
        database.exec('DELETE FROM held_path; UPDATE read_to SET "commit" = NULL'),
      ),
    add: (from, to, paths) =>
      transaction(database, () => {
        if (readTo() !== from) return false;
        const insert = database.prepare("INSERT OR IGNORE INTO held_path VALUES (?)");
        for (const added of paths) insert.run(added);
        database.prepare('UPDATE read_to SET "commit" = ?').run(to);
        return true;
      }),
    heldAt(at, asked) {
      const found: string[] = [];
      for (const path of asked) {
        const row = held.get(path, path, path) as Row;
        if (optionalText(row, "commit") !== at) return null;
        if (integer(row, "held") === 1) found.push(path);
      }
      return found;
    },
    close: () => database.close(),
  };
}
