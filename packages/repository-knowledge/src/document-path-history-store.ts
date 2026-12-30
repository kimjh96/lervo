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

/** A path itself, or a folder that a held path was in: "0" is the character after "/". */
const HELD = `
  SELECT 1 FROM held_path
  WHERE path = ?1 OR (path > ?1 || '/' AND path < ?1 || '0') LIMIT 1
`;

/** Another process moved the history on meanwhile, so this one's step must not follow it. */
class PathHistoryMovedError extends Error {
  readonly code = "path_history_moved";
}

export interface PathHistoryStore {
  /** The commit whose history was read, or null when none was. */
  readTo(): string | null;
  /** Forgets all of it, for a history that it is no part of. */
  clear(): void;
  /** Adds what the commits after `from`, where the kept history ends, up to `to` added. */
  add(from: string | null, to: string, paths: Iterable<string>): void;
  /** Whether a commit read so far held this file, or a file in this folder. */
  holds(path: string): boolean;
  close(): void;
}

function transaction(database: DatabaseSync, write: () => void): void {
  database.exec("BEGIN IMMEDIATE");
  try {
    write();
    database.exec("COMMIT");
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
        if (readTo() !== from) throw new PathHistoryMovedError("path history moved on");
        const insert = database.prepare("INSERT OR IGNORE INTO held_path VALUES (?)");
        for (const added of paths) insert.run(added);
        database.prepare('UPDATE read_to SET "commit" = ?').run(to);
      }),
    holds: (asked) => held.get(asked) !== undefined,
    close: () => database.close(),
  };
}
