import { chmod } from "node:fs/promises";
import { resolve } from "node:path";
import {
  createPrivateSqliteFile,
  isSqliteLockContention,
  openSqliteDatabase,
} from "@lervo/sqlite-connection";

/** A kernel-held SQLite writer lock covers publication and retention, including process death. */
export async function acquireTerminalRuntimeStoreLock(
  store: string,
): Promise<(() => Promise<void>) | null> {
  const path = resolve(store, ".materialize-lock.sqlite");
  createPrivateSqliteFile(path);
  await chmod(path, 0o600);
  const database = openSqliteDatabase(path, { busyTimeoutMs: 0 });
  try {
    database.exec("BEGIN IMMEDIATE;");
  } catch (error) {
    database.close();
    if (isSqliteLockContention(error)) return null;
    throw error;
  }
  return async () => {
    database.close();
  };
}
