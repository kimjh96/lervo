import { chmodSync, rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

import {
  OWNER_ONLY_FILE_MODE,
  createPrivateSqliteFile,
  openSqliteDatabase,
  SQLITE_BUSY_TIMEOUT_MS,
} from "@lervo/sqlite-connection";

import type {
  DocumentLifecycleEntry,
  DocumentLifecycleEvidence,
  DocumentLifecycleState,
} from "./document-lifecycle-model.js";
import {
  optionalText,
  relationDocumentsOf,
  relationLineageOf,
  relationPackageOf,
  rows,
  text,
} from "./relation-web-store-rows.js";
import {
  readStoredRelationWeb,
  RELATION_WEB_SCHEMA_VERSION,
  relationWebAdditions,
  relationWebTables,
  storedRevision,
  storedVersion,
} from "./relation-web-store-schema.js";
import {
  updateRelationDocumentFiles,
  type RelationDocumentFile,
} from "./relation-web-store-files.js";
import { updateStoredRelationWeb } from "./relation-web-store-update.js";
import { assembleRelationWeb, type RelationWeb } from "./relation-web.js";

/** Repository-relative location of the private, rebuildable relation web (ADR-0562). */
export const RELATION_WEB_STATE_PATH = ".lervo/state/relation-web.sqlite";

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
 * Reads the stored web. A missing, unreadable, or differently versioned store is null, so the
 * caller extracts every document again; the store holds nothing that cannot be rebuilt.
 */
export function readRelationWebStore(path: string): RelationWeb | null {
  return readStoredRelationWeb(path, (database) =>
    assembleRelationWeb({
      documents: relationDocumentsOf(
        rows(database, "SELECT * FROM documents"),
        rows(database, "SELECT * FROM edges ORDER BY rowid"),
      ),
      trackedFiles: rows(database, "SELECT path FROM tracked_files").map((row) =>
        text(row, "path"),
      ),
      packages: rows(database, "SELECT name, directory FROM packages").map(relationPackageOf),
      commands: rows(database, "SELECT name FROM commands").map((row) => text(row, "name")),
      lineage: rows(database, "SELECT * FROM lineage").map(relationLineageOf),
      observedRevision: storedRevision(database),
    }),
  );
}

/** The stored document lifecycle rows, or an empty list when the store is missing or other. */
export function readRelationWebLifecycle(path: string): DocumentLifecycleEntry[] {
  return (
    readStoredRelationWeb(path, (database) =>
      rows(database, "SELECT * FROM lifecycle ORDER BY path").map((row) => ({
        path: text(row, "path"),
        state: text(row, "state") as DocumentLifecycleState,
        reasons: JSON.parse(text(row, "reasons")) as DocumentLifecycleEvidence[],
        assessedRevision: optionalText(row, "assessed_revision"),
        verifiedRevision: optionalText(row, "verified_revision"),
        supersededParts: JSON.parse(text(row, "superseded_parts")) as string[],
      })),
    ) ?? []
  );
}

function writeLifecycle(
  database: DatabaseSync,
  web: RelationWeb,
  lifecycle: readonly DocumentLifecycleEntry[] | "keep",
): void {
  if (lifecycle === "keep") {
    // Rows of documents that still exist stay; each carries the revisions it was computed at.
    const remove = database.prepare("DELETE FROM lifecycle WHERE path = ?");
    for (const row of rows(database, "SELECT path FROM lifecycle"))
      if (!web.documents.has(text(row, "path"))) remove.run(text(row, "path"));
    return;
  }
  database.exec("DELETE FROM lifecycle");
  const insert = database.prepare("INSERT INTO lifecycle VALUES (?, ?, ?, ?, ?, ?)");
  for (const entry of lifecycle)
    insert.run(
      entry.path,
      entry.state,
      JSON.stringify(entry.reasons),
      entry.assessedRevision,
      entry.verifiedRevision,
      JSON.stringify(entry.supersededParts),
    );
}

/**
 * Brings the stored web to `web` in one transaction, writing only the rows that differ
 * (`relation-web-store-update.ts`). A failure rolls back, so the previous web stays in place; the
 * caller reports `relation_web_stale`. A store that cannot be opened or migrated is deleted and
 * created again, because it is a rebuildable projection. `lifecycle` replaces the lifecycle rows,
 * or `"keep"` keeps the rows of documents that still exist. `files` replaces what is known of the
 * documents' files; without it that stays, because it names the bytes it was read from.
 */
export function writeRelationWebStore(
  path: string,
  web: RelationWeb,
  builtAt: string,
  lifecycle: readonly DocumentLifecycleEntry[] | "keep",
  files?: ReadonlyMap<string, RelationDocumentFile>,
): void {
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
      updateStoredRelationWeb(database, web, builtAt);
      writeLifecycle(database, web, lifecycle);
      if (files !== undefined) updateRelationDocumentFiles(database, files);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  } finally {
    database.close();
  }
}
