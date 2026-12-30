// One writer at a time of a small private file that several processes read whole and write back.
// A kernel-held SQLite lock on a file beside it is released even when its holder dies.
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
    for (;;) {
      try {
        database.exec("BEGIN IMMEDIATE;");
        break;
      } catch (error) {
        if (!isSqliteLockContention(error) || Date.now() >= deadline) throw error;
        await delay(RETRY_MS);
      }
    }
  } catch (error) {
    database.close();
    throw error;
  }
  return () => letGo(database);
}

/**
 * Commits, so the first holder leaves the file with SQLite's first page. A file without one makes
 * every later holder create and delete a journal to write that page. The page is all a holder can
 * leave: when it cannot be written, for example because a waiter reads the file, closing lets the
 * lock go without it and the next holder writes it.
 */
function letGo(database: DatabaseSync): void {
  try {
    database.exec("COMMIT;");
  } catch {
    // Nothing of the holder's is in the file; what it guarded is already written.
  } finally {
    database.close();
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
