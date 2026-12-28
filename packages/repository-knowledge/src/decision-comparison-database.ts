// ADR-0930: the private database of decision comparisons, under the evidence root that every
// worktree of the repository shares: its tables, its version, and a file that cannot be used.
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import {
  OWNER_ONLY_FILE_MODE,
  createPrivateSqliteFile,
  isSqliteUnusableFile,
  openSqliteDatabase,
  SQLITE_BUSY_TIMEOUT_MS,
} from "@lervo/sqlite-connection";

import { integer, type Row } from "./relation-web-store-rows.js";

/** The store of every checkout of a repository, in its main checkout. */
export const DECISION_COMPARISON_STATE_PATH = ".lervo/state/decision-comparisons.sqlite";
/** Held while an unusable file is replaced; it stays, so that every process locks the same file. */
const RESTART_LOCK_SUFFIX = ".restart-lock";
/** The next database while it is prepared under that lock; one left by a stopped process is redone. */
const RESTARTING_SUFFIX = ".restarting";
const SIDE_FILE_SUFFIXES = ["-journal", "-wal", "-shm"];
const SCHEMA_VERSION = 1;

const tables = [
  "CREATE TABLE request(checkout TEXT NOT NULL, path TEXT NOT NULL, blob TEXT NOT NULL, requested_at TEXT NOT NULL, PRIMARY KEY(checkout, path))",
  "CREATE TABLE comparison(record TEXT PRIMARY KEY, path TEXT NOT NULL, picked_at TEXT, left_out INTEGER NOT NULL, calls INTEGER NOT NULL, tokens INTEGER NOT NULL, unmeasured_calls INTEGER NOT NULL, failures INTEGER NOT NULL, reason TEXT, retry_at TEXT, updated_at TEXT NOT NULL, told_at TEXT, picked_base TEXT)",
  "CREATE TABLE pair(record TEXT NOT NULL, older TEXT NOT NULL, older_hash TEXT NOT NULL, state TEXT NOT NULL, older_quote TEXT NOT NULL, new_quote TEXT NOT NULL, why TEXT NOT NULL, told_at TEXT, PRIMARY KEY(record, older))",
  "CREATE TABLE kept(older TEXT NOT NULL, older_quote TEXT NOT NULL, new_quote TEXT NOT NULL, record_path TEXT NOT NULL, reason TEXT NOT NULL, kept_at TEXT NOT NULL, PRIMARY KEY(older, older_quote, new_quote))",
  "CREATE TABLE decision_text(path TEXT PRIMARY KEY, blob TEXT NOT NULL, content_hash TEXT NOT NULL, decision_hash TEXT)",
  "CREATE TABLE restart(at TEXT NOT NULL)",
  "CREATE TABLE restored(checkout TEXT PRIMARY KEY, lost INTEGER NOT NULL, told_at TEXT)",
  "CREATE TABLE call_day(day TEXT NOT NULL, lane TEXT NOT NULL, calls INTEGER NOT NULL, PRIMARY KEY(day, lane))",
];

/** The store was written by another version of Lervo; it is left as it is and not read. */
export class DecisionComparisonStoreError extends Error {
  readonly code = "decision_comparison_store_version";
}

/** The file holds no usable database, and it could not be replaced; `reason` says what failed. */
export class DecisionComparisonRestartError extends Error {
  readonly code = "decision_comparison_restart_failed";
  readonly reason: string;

  constructor(cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      `The decision comparison state is damaged, and Lervo could not start it again: ${reason}`,
      { cause },
    );
    this.reason = reason;
  }
}

export interface DecisionComparisonOpening {
  now: Date;
  /** How long a statement waits, without yielding, for another process's lock. */
  lockWaitMs?: number;
}

/** Creates the file owner-only before SQLite opens it; its journal takes the same mode. */
function openPrivateFile(path: string, busyTimeoutMs: number): DatabaseSync {
  createPrivateSqliteFile(path);
  chmodSync(path, OWNER_ONLY_FILE_MODE);
  return openSqliteDatabase(path, { busyTimeoutMs });
}

/** A database that replaces an unusable one is created with the time of that restart in it. */
function openDatabase(path: string, busyTimeoutMs: number, restartedAt?: Date): DatabaseSync {
  const database = openPrivateFile(path, busyTimeoutMs);
  const storedVersion = () =>
    integer(database.prepare("PRAGMA user_version").get() as Row, "user_version");
  try {
    // A turn end only reads, so a store that has its tables is opened without the write lock.
    // The version stands in the file's header, so the table list behind it is read as well.
    if (storedVersion() === SCHEMA_VERSION) {
      database.prepare("SELECT count(*) FROM sqlite_schema").get();
      return database;
    }
    database.exec("BEGIN IMMEDIATE");
    const version = storedVersion();
    if (version === 0) {
      for (const table of tables) database.exec(table);
      if (restartedAt)
        database.prepare("INSERT INTO restart VALUES (?)").run(restartedAt.toISOString());
      database.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    } else if (version !== SCHEMA_VERSION)
      throw new DecisionComparisonStoreError(`decision comparison store has version ${version}`);
    database.exec("COMMIT");
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

function removeFiles(path: string, suffixes: readonly string[]): void {
  for (const suffix of suffixes) rmSync(`${path}${suffix}`, { force: true });
}

/**
 * Opens a file only when all of it can be read, else returns null. It reads every page, so it is
 * asked only after a statement already failed on the file, never when a store is simply opened.
 */
function openWholeDatabase(path: string, busyTimeoutMs: number): DatabaseSync | null {
  let database: DatabaseSync | null = null;
  try {
    database = openDatabase(path, busyTimeoutMs);
    const row = database.prepare("PRAGMA integrity_check(1)").get() as Row;
    if (row.integrity_check === "ok") return database;
  } catch (error) {
    if (!isSqliteUnusableFile(error)) {
      database?.close();
      throw error;
    }
  }
  database?.close();
  return null;
}

/**
 * Replaces a file that holds no usable database, one process at a time. A process that waited for
 * the lock may find the file another one just started, which already holds requests, so the file is
 * read again under the lock and replaced only when it is still unusable. The unusable file stays
 * until the next database, which already says that it was restarted, takes its name in one step: a
 * process that stops anywhere before that leaves the restart to the next one. So does a restart
 * that fails, which says why, because the damage alone would hide a directory nobody can write.
 */
function restartDatabase(path: string, now: Date, lockWaitMs: number): DatabaseSync {
  try {
    return replaceUnusableFile(path, now, lockWaitMs);
  } catch (error) {
    throw new DecisionComparisonRestartError(error);
  }
}

function replaceUnusableFile(path: string, now: Date, lockWaitMs: number): DatabaseSync {
  const lock = openPrivateFile(`${path}${RESTART_LOCK_SUFFIX}`, lockWaitMs);
  try {
    lock.exec("BEGIN IMMEDIATE");
    const whole = openWholeDatabase(path, lockWaitMs);
    if (whole !== null) return whole;
    const next = `${path}${RESTARTING_SUFFIX}`;
    removeFiles(next, ["", ...SIDE_FILE_SUFFIXES]);
    openDatabase(next, lockWaitMs, now).close();
    // SQLite would read what the unusable file left beside it as part of the next database.
    removeFiles(path, SIDE_FILE_SUFFIXES);
    renameSync(next, path);
    return openDatabase(path, lockWaitMs);
  } finally {
    lock.close();
  }
}

/**
 * Opens the database of one evidence root. `existing` returns null without creating one. A file
 * that holds no usable database is started again, and the new one says when. What it lost is asked
 * again: each checkout restores its own requests when it next reads the store, and an answer that
 * kept a pair has to be given again. One of another version is left alone and refused.
 */
export function openDecisionComparisonDatabase(
  evidenceRoot: string,
  mode: "existing" | "create",
  { now, lockWaitMs = SQLITE_BUSY_TIMEOUT_MS }: DecisionComparisonOpening,
): DatabaseSync | null {
  const path = join(evidenceRoot, DECISION_COMPARISON_STATE_PATH);
  if (mode === "existing" && !existsSync(path)) return null;
  mkdirSync(dirname(path), { recursive: true });
  try {
    return openDatabase(path, lockWaitMs);
  } catch (error) {
    if (!isSqliteUnusableFile(error)) throw error;
    return restartDatabase(path, now, lockWaitMs);
  }
}

/**
 * Starts the file again after a statement on the open store found a damaged page, which opening it
 * did not read. The next store opened says so; a file another process replaced meanwhile is kept.
 */
export function restartDecisionComparisonDatabase(
  evidenceRoot: string,
  { now, lockWaitMs = SQLITE_BUSY_TIMEOUT_MS }: DecisionComparisonOpening,
): void {
  restartDatabase(join(evidenceRoot, DECISION_COMPARISON_STATE_PATH), now, lockWaitMs).close();
}
