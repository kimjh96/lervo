import type { DatabaseSync } from "node:sqlite";

import { configureCheckpointPolicy, type CheckpointOptions } from "./checkpoint-policy.js";
import { bindDatabaseMetadata, databaseMetadataMatches } from "./database-metadata.js";
import { hasSupplementalIndexes, migrateDatabase, storageSchemaVersion } from "./migrations.js";
import {
  migrateReportStorage,
  readStorageFormat,
  reportStorageSchemaVersion,
  verifyReportSchema,
} from "./report-schema.js";
import { sqliteRow } from "./sqlite-row.js";
import { undoTransaction } from "./undo-transaction.js";

export interface DatabaseInitialization extends CheckpointOptions {
  projectId: string;
  /** `sqlite_v1` moves the store to the report format; an absent value keeps its format. */
  reportStorage?: "sqlite_v1" | "existing_sqlite_v1";
}

/**
 * Whether initialization would change nothing: the store has the format asked for, every index,
 * and this project's metadata. It takes no write lock. A store that differs in any way, a wrong
 * project or an unsupported version included, is not current, so the locked path judges it.
 */
function isCurrent(database: DatabaseSync, options: DatabaseInitialization): boolean {
  const version = sqliteRow(database.prepare("PRAGMA user_version").get())?.user_version;
  if (version !== storageSchemaVersion && version !== reportStorageSchemaVersion) return false;
  if (options.reportStorage === "sqlite_v1" && version !== reportStorageSchemaVersion) return false;
  return (
    hasSupplementalIndexes(database) &&
    databaseMetadataMatches(database, options.projectId, version)
  );
}

/**
 * Creates or migrates the schema, binds the store to its project, and sets the connection's
 * checkpoint policy. Only a store that needs a change is locked for writing: a lock taken at every
 * open made each hook and command wait behind any other writer, up to the busy timeout, to write
 * nothing. The policy is set before the commit, so the commit that creates a store already follows
 * it and a policy that cannot be set leaves no store behind.
 */
export function initializeDatabase(database: DatabaseSync, options: DatabaseInitialization): void {
  if (isCurrent(database, options)) {
    adoptFormat(database, options);
    return;
  }
  database.exec("BEGIN IMMEDIATE;");
  try {
    migrateDatabase(database, "nested");
    if (options.reportStorage === "sqlite_v1") migrateReportStorage(database);
    bindDatabaseMetadata(database, options.projectId, "nested", adoptFormat(database, options));
    database.exec("COMMIT;");
  } catch (error) {
    undoTransaction(database, "ROLLBACK;");
    throw error;
  }
}

/** Verifies the layout of the store's format and sets the policy that format's writer needs. */
function adoptFormat(database: DatabaseSync, options: DatabaseInitialization): 3 | 4 {
  const format = readStorageFormat(database);
  const reports = format === reportStorageSchemaVersion;
  if (reports) verifyReportSchema(database);
  configureCheckpointPolicy(database, options, options.reportStorage !== undefined && reports);
  return format;
}
