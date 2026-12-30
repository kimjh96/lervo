import { DatabaseSync, type DatabaseSyncOptions } from "node:sqlite";

/** Lock wait for ordinary stores; a writer elsewhere holds a lock for at most a few seconds. */
export const SQLITE_BUSY_TIMEOUT_MS = 5_000;

export interface SqliteConnectionOptions extends DatabaseSyncOptions {
  /**
   * How long any statement waits for another connection's lock. Zero makes a lock attempt fail
   * at once, for callers that treat a held lock as an answer.
   */
  busyTimeoutMs: number;
}

/**
 * Opens a connection whose first statement installs the busy handler. A journal-mode or schema
 * statement that ran before it would fail at once while another process held the database, for
 * example during its recovery or migration, instead of waiting for the lock.
 */
export function openSqliteDatabase(path: string, options: SqliteConnectionOptions): DatabaseSync {
  const { busyTimeoutMs, ...databaseOptions } = options;
  if (!Number.isSafeInteger(busyTimeoutMs) || busyTimeoutMs < 0 || busyTimeoutMs > 60_000)
    throw new RangeError("busyTimeoutMs must be a safe integer from 0 to 60,000.");
  const database = new DatabaseSync(path, databaseOptions);
  try {
    database.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
  } catch (error) {
    database.close();
    throw error;
  }
  return database;
}

/**
 * Whether a statement failed only because another connection held a lock it needed:
 * `SQLITE_BUSY` (5) or `SQLITE_LOCKED` (6), including their extended codes.
 */
export function isSqliteLockContention(error: unknown): boolean {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === "number" && [5, 6].includes(code & 0xff);
}

/**
 * Whether opening or reading a database failed because the file holds no usable database:
 * `SQLITE_CORRUPT` (11) or `SQLITE_NOTADB` (26), including their extended codes. A permission, an
 * I/O error, a full disk, or a defect is not one of them.
 */
export function isSqliteUnusableFile(error: unknown): boolean {
  return SQLITE_UNUSABLE_FILE_RESULTS.has(sqliteResultName(error) ?? "");
}

/** The results, by SQLite's name, that say the file itself is damaged, so reading it again fails. */
export const SQLITE_UNUSABLE_FILE_RESULTS: ReadonlySet<string> = new Set([
  "SQLITE_CORRUPT",
  "SQLITE_NOTADB",
]);

/** The names of SQLite's primary result codes a failed read or write meets, by number. */
const RESULT_NAMES: Readonly<Record<number, string>> = {
  5: "SQLITE_BUSY",
  8: "SQLITE_READONLY",
  10: "SQLITE_IOERR",
  11: "SQLITE_CORRUPT",
  13: "SQLITE_FULL",
  14: "SQLITE_CANTOPEN",
  26: "SQLITE_NOTADB",
};

/**
 * SQLite's own name for the result a statement failed with, or its number when this table has no
 * name for it; null for an error that is not SQLite's. Every such error has one code, which tells
 * none apart.
 */
export function sqliteResultName(error: unknown): string | null {
  const errcode = (error as { errcode?: unknown } | null)?.errcode;
  if (typeof errcode !== "number") return null;
  const primary = errcode & 0xff;
  return RESULT_NAMES[primary] ?? `SQLITE_${primary}`;
}
