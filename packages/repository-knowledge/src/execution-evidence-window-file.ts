import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  isSqliteLockContention,
  isSqliteUnusableFile,
  openSqliteDatabase,
  restrictSqliteFileToOwner,
} from "@lervo/sqlite-connection";

import { WINDOW_TOTALS_TABLE } from "./execution-window-totals.js";

/** ADR-0794: the private file that holds the carried execution window, beside the anchor. */
export const EXECUTION_EVIDENCE_WINDOW_PATH =
  ".lervo/state/knowledge/execution-evidence-window.sqlite";

/**
 * The shape of the window's tables, kept as the file's `user_version`. Change it with any change to
 * the tables: a file of another shape holds no usable window and its tables are made again, where
 * `CREATE TABLE IF NOT EXISTS` kept its old tables and every write to them failed until someone
 * removed the file (Bora, #1837). A file written before the shape was kept reads as shape 0.
 */
const WINDOW_SHAPE = 2;

const WINDOW_TABLES = `
  CREATE TABLE IF NOT EXISTS header (
    id INTEGER PRIMARY KEY CHECK (id = 1), adapter TEXT NOT NULL, project_id TEXT NOT NULL,
    through_seq INTEGER NOT NULL, through_event_id TEXT NOT NULL, through_hash TEXT NOT NULL,
    maximum_events INTEGER NOT NULL, maximum_bytes INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS members (
    position INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL, type TEXT NOT NULL,
    content TEXT NOT NULL, content_hash TEXT NOT NULL);
  ${WINDOW_TOTALS_TABLE}
  CREATE TABLE IF NOT EXISTS member_units_header (
    id INTEGER PRIMARY KEY CHECK (id = 1), derivation TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS member_units (
    position INTEGER PRIMARY KEY, unit_id TEXT NOT NULL, unit_version_id TEXT NOT NULL,
    bytes_before INTEGER NOT NULL, bytes INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS member_units_by_unit ON member_units (unit_id);
  CREATE INDEX IF NOT EXISTS member_units_by_version ON member_units (unit_version_id);
  CREATE INDEX IF NOT EXISTS member_units_by_bytes ON member_units (bytes_before);
  CREATE TABLE IF NOT EXISTS verification_units_header (
    id INTEGER PRIMARY KEY CHECK (id = 1), derivation TEXT NOT NULL, through_seq INTEGER NOT NULL,
    through_event_id TEXT NOT NULL, through_hash TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS verification_units (
    verification_id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, event_id TEXT NOT NULL,
    completion_digest TEXT NOT NULL, bytes INTEGER, unit_id TEXT, unit_version_id TEXT);`;

const shapeOf = (db: DatabaseSync): number =>
  Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);

/**
 * Gives the file this build's tables, empty, unless it has them. A file of another shape is a sound
 * database, so its tables are dropped and made again in the one transaction that checks the shape,
 * and the file stays: removing it, as a replacement did, failed the collections that had it open
 * with I/O errors and missing tables (Bora, #1837: 7 and 18 of 90 concurrent collections). Another
 * connection then waits for the lock, which `windowMissed` names, or reads the new shape.
 * `verified-execution-window.test.ts` pins the tables' text to the shape, so tables changed without
 * a new shape fail it.
 */
function shapeWindow(db: DatabaseSync): void {
  if (shapeOf(db) === WINDOW_SHAPE) return;
  // Begun outside the try: a lock it waited for in vain throws as itself, with nothing to roll back.
  db.exec("BEGIN IMMEDIATE");
  try {
    if (shapeOf(db) !== WINDOW_SHAPE) {
      const kept = db
        .prepare("SELECT type, name FROM sqlite_master WHERE type IN ('table', 'view')")
        .all() as { type: string; name: string }[];
      // The table AUTOINCREMENT keeps is SQLite's own, and dropping `members` empties it.
      for (const { type, name } of kept.filter((entry) => !entry.name.startsWith("sqlite_")))
        db.exec(
          `DROP ${type === "view" ? "VIEW" : "TABLE"} IF EXISTS "${name.replaceAll('"', '""')}"`,
        );
      db.exec(`${WINDOW_TABLES}\n PRAGMA user_version = ${WINDOW_SHAPE};`);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * ADR-0794: one private database beside the anchor holds the window a collection verified, so the
 * next collection extends it with the events appended since instead of reading it again. The
 * header names the event the window runs through; ADR-0813 extends from there even when the
 * anchor moved without it. A change writes only the members that enter and leave. Losing it costs
 * one newest-first read of the window.
 */
export function openWindow(root: string): DatabaseSync {
  const path = resolve(root, EXECUTION_EVIDENCE_WINDOW_PATH);
  mkdirSync(resolve(path, ".."), { recursive: true, mode: 0o700 });
  const db = openSqliteDatabase(path, { busyTimeoutMs: 1_000 });
  try {
    restrictSqliteFileToOwner(path);
    db.exec("PRAGMA journal_mode = WAL");
    shapeWindow(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * What `work` returns from one transaction over this build's tables, or `reshaped` when a
 * collection of another build has made the file's tables its own since `openWindow` shaped them.
 * The shape is read inside the transaction, so no such collection comes between it and `work`.
 */
export function inWindow<T>(
  db: DatabaseSync,
  access: "read" | "write",
  work: () => T,
): T | "reshaped" {
  // Begun outside the try: a lock it waited for in vain throws as itself, with nothing to roll back.
  db.exec(access === "read" ? "BEGIN" : "BEGIN IMMEDIATE");
  try {
    const result = shapeOf(db) === WINDOW_SHAPE ? work() : "reshaped";
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * Whether a failure of the carried window only means none holds this time: another connection holds
 * a lock it needs, or the file holds no usable database. Either costs one newest-first read, and a
 * replacement discards an unusable file. Any other failure, such as a permission, an I/O error, a
 * full disk, or a defect, is the collection's own and throws as itself (ADR-0649).
 */
export const windowMissed = (error: unknown) =>
  isSqliteLockContention(error) || isSqliteUnusableFile(error);

/**
 * Removes a window file that holds no usable database, and its journal, so the next open makes an
 * empty window of this shape. Only such a file: one SQLite opens is shaped again in place.
 */
export function discardWindow(root: string): void {
  for (const suffix of ["", "-wal", "-shm"])
    rmSync(`${resolve(root, EXECUTION_EVIDENCE_WINDOW_PATH)}${suffix}`, { force: true });
}
