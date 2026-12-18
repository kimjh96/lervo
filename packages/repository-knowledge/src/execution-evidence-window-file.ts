import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  isSqliteLockContention,
  isSqliteUnusableFile,
  openSqliteDatabase,
} from "@lervo/sqlite-connection";

import { WINDOW_TOTALS_TABLE } from "./execution-window-totals.js";

/** ADR-0794: the private file that holds the carried execution window, beside the anchor. */
export const EXECUTION_EVIDENCE_WINDOW_PATH =
  ".lervo/state/knowledge/execution-evidence-window.sqlite";

/**
 * The shape of the window's tables, kept as the file's `user_version`. Change it with any change to
 * the tables: a file of another shape holds no usable window and is replaced, where `CREATE TABLE IF
 * NOT EXISTS` kept its old tables and every write to them failed until someone removed the file
 * (Bora, #1837). A file written before the shape was kept reads as shape 0 and is replaced once.
 */
const WINDOW_SHAPE = 1;

const WINDOW_TABLES = `
  CREATE TABLE IF NOT EXISTS header (
    id INTEGER PRIMARY KEY CHECK (id = 1), adapter TEXT NOT NULL, project_id TEXT NOT NULL,
    through_seq INTEGER NOT NULL, through_event_id TEXT NOT NULL, through_hash TEXT NOT NULL,
    maximum_events INTEGER NOT NULL, maximum_bytes INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS members (
    position INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL, type TEXT NOT NULL,
    content TEXT NOT NULL, content_hash TEXT NOT NULL);
  ${WINDOW_TOTALS_TABLE}`;

/** A window file whose tables have another shape than this build's. */
class WindowOfAnotherShape extends Error {
  constructor(readonly shape: number) {
    super(`the execution evidence window has shape ${shape}, not ${WINDOW_SHAPE}`);
    this.name = "WindowOfAnotherShape";
  }
}

const shapeOf = (db: DatabaseSync): number =>
  Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);

/**
 * Makes an empty file a window of this build's shape, and refuses a file of another shape. The
 * check and the tables are one transaction, so a file another connection is creating is never
 * read as one of another shape. `verified-execution-window.test.ts` pins the tables' text to the
 * shape, so tables changed without a new shape fail it.
 */
function shapeWindow(db: DatabaseSync): void {
  if (shapeOf(db) === WINDOW_SHAPE) return;
  // Begun outside the try: a lock it waited for in vain throws as itself, with nothing to roll back.
  db.exec("BEGIN IMMEDIATE");
  try {
    const shape = shapeOf(db);
    if (shape !== WINDOW_SHAPE) {
      const tables = db.prepare("SELECT count(*) AS n FROM sqlite_master").get() as { n: number };
      if (Number(tables.n) > 0) throw new WindowOfAnotherShape(shape);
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
    chmodSync(path, 0o600);
    db.exec("PRAGMA journal_mode = WAL");
    shapeWindow(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * Whether a failure of the carried window only means none holds this time: another connection holds
 * a lock it needs, or the file holds no usable database or a window of another shape. Either costs
 * one newest-first read, and a replacement discards the file. Any other failure, such as a
 * permission, an I/O error, a full disk, or a defect, is the collection's own and throws as itself
 * (ADR-0649).
 */
export const windowMissed = (error: unknown) =>
  isSqliteLockContention(error) ||
  isSqliteUnusableFile(error) ||
  error instanceof WindowOfAnotherShape;

/** Removes the window file and its journal, so the next open makes an empty window of this shape. */
export function discardWindow(root: string): void {
  for (const suffix of ["", "-wal", "-shm"])
    rmSync(`${resolve(root, EXECUTION_EVIDENCE_WINDOW_PATH)}${suffix}`, { force: true });
}
