// The one writer at a time of a small private file that several processes read whole and write
// back: the pending sends (ADR-0670) and the hosted launch records. `lervo workspace send`, the
// core link, and each launch run in different processes; without the lock, two overlapping writes
// lose one of them, such as a send still waiting for delivery or a member's launch record. A
// kernel-held SQLite lock is released even when its holder dies.
import { constants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { isSqliteLockContention, openSqliteDatabase } from "@lervo/sqlite-connection";

/** How long a writer waits for another; each holds the lock only to rewrite a small file. */
const LOCK_WAIT_MS = 2_000;
const RETRY_MS = 10;

/**
 * Runs `update` while holding the lock beside `path`. It waits asynchronously, so a core link
 * that waits never blocks its other sessions, and throws when the wait runs out.
 */
export async function withPrivateFileLock<T>(path: string, update: () => Promise<T>): Promise<T> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const lockPath = `${path}.lock`;
  // Created owner-only before SQLite opens it; its journal takes the same mode.
  const file = await open(
    lockPath,
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
    0o600,
  );
  await file.close();
  const database = openSqliteDatabase(lockPath, { busyTimeoutMs: 0 });
  try {
    const deadline = Date.now() + LOCK_WAIT_MS;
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
