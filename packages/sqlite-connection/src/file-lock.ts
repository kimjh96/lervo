// One writer at a time of a small private file that several processes read whole and write back.
// A kernel-held SQLite lock on a file beside it is released even when its holder dies.
import { constants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { isSqliteLockContention, openSqliteDatabase } from "./connection.js";

/** How long a writer waits for another by default; each holds the lock only to rewrite a file. */
export const SQLITE_FILE_LOCK_WAIT_MS = 2_000;
const RETRY_MS = 10;

/**
 * Runs `update` while holding the SQLite lock at `lockPath`. It waits asynchronously, so a
 * process that waits never blocks its other work, and throws the lock-contention error when the
 * wait runs out; `isSqliteLockContention` recognizes it.
 */
export async function withSqliteFileLock<T>(
  lockPath: string,
  update: () => Promise<T>,
  options: { waitMs?: number } = {},
): Promise<T> {
  await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });
  // Created owner-only before SQLite opens it; its journal takes the same mode.
  const file = await open(
    lockPath,
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
    0o600,
  );
  await file.close();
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
    try {
      return await update();
    } finally {
      database.exec("ROLLBACK;");
    }
  } finally {
    database.close();
  }
}
