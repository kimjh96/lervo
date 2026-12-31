// One writer at a time of a small private file that several processes read whole and write back.
// A kernel-held SQLite lock on a file beside it is released even when its holder dies.
import { statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

import { isSqliteLockContention, openSqliteDatabase } from "./connection.js";
import { createPrivateSqliteFile } from "./private-file.js";

/** How long a writer waits for another by default; each holds the lock only to rewrite a file. */
export const SQLITE_FILE_LOCK_WAIT_MS = 2_000;
const RETRY_MS = 10;

/**
 * Takes the SQLite lock at `lockPath` and returns what lets it go. It waits asynchronously, so a
 * process that waits never blocks its other work, and throws the lock-contention error when the
 * wait runs out; `isSqliteLockContention` recognizes it.
 */
export async function acquireSqliteFileLock(
  lockPath: string,
  options: { waitMs?: number } = {},
): Promise<() => void> {
  await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });
  createPrivateSqliteFile(lockPath);
  const database = openSqliteDatabase(lockPath, { busyTimeoutMs: 0 });
  try {
    const deadline = Date.now() + (options.waitMs ?? SQLITE_FILE_LOCK_WAIT_MS);
    await begin(database, deadline);
    if (keptFirstPage(database, lockPath)) await begin(database, deadline);
  } catch (error) {
    database.close();
    throw error;
  }
  return () => {
    try {
      database.exec("ROLLBACK;");
    } finally {
      database.close();
    }
  };
}

async function begin(database: DatabaseSync, deadline: number): Promise<void> {
  for (;;) {
    try {
      database.exec("BEGIN IMMEDIATE;");
      return;
    } catch (error) {
      if (!isSqliteLockContention(error) || Date.now() >= deadline) throw error;
      await delay(RETRY_MS);
    }
  }
}

/**
 * Gives an empty lock file SQLite's first page, which lets the lock go; false when it is still held.
 * On a file without that page every holder creates and deletes a journal. It is written before the
 * holder's work, so its failure never takes the place of what the work answers. While a waiter reads
 * the file it cannot be written: the lock stays held, and a later holder writes the page.
 */
function keptFirstPage(database: DatabaseSync, lockPath: string): boolean {
  if (statSync(lockPath, { throwIfNoEntry: false })?.size !== 0) return false;
  try {
    database.exec("COMMIT;");
    return true;
  } catch (error) {
    if (!isSqliteLockContention(error)) throw error;
    return false;
  }
}

/** Runs `update` while holding the SQLite lock at `lockPath`; see `acquireSqliteFileLock`. */
export async function withSqliteFileLock<T>(
  lockPath: string,
  update: () => Promise<T>,
  options: { waitMs?: number } = {},
): Promise<T> {
  const release = await acquireSqliteFileLock(lockPath, options);
  try {
    return await update();
  } finally {
    release();
  }
}
