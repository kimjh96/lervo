// The one way to write the stored relation web: one transaction on a store of this release's version.
import { chmodSync, rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

import {
  OWNER_ONLY_FILE_MODE,
  createPrivateSqliteFile,
  openSqliteDatabase,
  SQLITE_BUSY_TIMEOUT_MS,
} from "@lervo/sqlite-connection";

import {
  RELATION_WEB_SCHEMA_VERSION,
  relationWebAdditions,
  relationWebTables,
  storedVersion,
} from "./relation-web-store-schema.js";

function removeStore(path: string): void {
  for (const suffix of ["", "-journal", "-wal", "-shm"])
    rmSync(`${path}${suffix}`, { force: true });
}

function openStore(path: string): DatabaseSync {
  createPrivateSqliteFile(path);
  chmodSync(path, OWNER_ONLY_FILE_MODE);
  return openSqliteDatabase(path, { busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS });
}

/**
 * Runs `write` in one transaction. A failure rolls back, so the previous web stays in place; the
 * caller reports `relation_web_stale`. A store that cannot be opened or migrated is deleted and
 * created again, because it is a rebuildable projection.
 */
export function writeStoredRelationWeb<T>(path: string, write: (database: DatabaseSync) => T): T {
  let database: DatabaseSync | undefined;
  try {
    database = openStore(path);
    const version = storedVersion(database);
    if (version !== 0 && version !== RELATION_WEB_SCHEMA_VERSION)
      throw new Error("other schema version");
  } catch {
    database?.close();
    removeStore(path);
    database = openStore(path);
  }
  try {
    database.exec("BEGIN IMMEDIATE");
    try {
      if (storedVersion(database) !== RELATION_WEB_SCHEMA_VERSION) {
        for (const statement of relationWebTables) database.exec(statement);
        database.exec(`PRAGMA user_version = ${RELATION_WEB_SCHEMA_VERSION}`);
      }
      for (const statement of relationWebAdditions) database.exec(statement);
      const result = write(database);
      database.exec("COMMIT");
      return result;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  } finally {
    database.close();
  }
}
