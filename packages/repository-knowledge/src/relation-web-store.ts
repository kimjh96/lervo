import { constants, chmodSync, closeSync, openSync, rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

import { openSqliteDatabase, SQLITE_BUSY_TIMEOUT_MS } from "@lervo/sqlite-connection";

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
  relationWebIndexes,
  relationWebTables,
  storedRevision,
  storedVersion,
} from "./relation-web-store-schema.js";
import { assembleRelationWeb, type RelationWeb } from "./relation-web.js";

/** Repository-relative location of the private, rebuildable relation web (ADR-0562). */
export const RELATION_WEB_STATE_PATH = ".lervo/state/relation-web.sqlite";

function removeStore(path: string): void {
  for (const suffix of ["", "-journal", "-wal", "-shm"])
    rmSync(`${path}${suffix}`, { force: true });
}

function openStore(path: string): DatabaseSync {
  const descriptor = openSync(
    path,
    constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  closeSync(descriptor);
  chmodSync(path, 0o600);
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

function insertWeb(database: DatabaseSync, web: RelationWeb, builtAt: string): void {
  const meta = database.prepare("INSERT INTO meta(key, value) VALUES (?, ?)");
  meta.run("observedRevision", web.observedRevision ?? "");
  meta.run("builtAt", builtAt);
  const document = database.prepare("INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const edge = database.prepare("INSERT INTO edges VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const item of web.documents.values()) {
    document.run(
      item.path,
      item.contentHash,
      item.extractorVersion,
      item.observedRevision,
      item.adr,
      item.status,
      item.truncated ? 1 : 0,
      item.role,
      item.historical ? 1 : 0,
    );
    for (const value of item.edges)
      edge.run(
        value.evidence.sourceDocument,
        value.kind,
        value.from,
        value.to,
        value.evidence.line,
        value.evidence.strength,
        value.evidence.extractorVersion,
        value.evidence.observedRevision,
        value.part ?? null,
      );
  }
  const file = database.prepare("INSERT INTO tracked_files VALUES (?)");
  for (const path of web.trackedFiles) file.run(path);
  const workspacePackage = database.prepare("INSERT INTO packages VALUES (?, ?)");
  for (const [name, directory] of web.packages) workspacePackage.run(name, directory);
  const command = database.prepare("INSERT INTO commands VALUES (?)");
  for (const name of web.commands) command.run(name);
  const lineage = database.prepare("INSERT INTO lineage VALUES (?, ?, ?, ?)");
  for (const record of web.lineage)
    lineage.run(record.kind, record.from, record.to ?? null, record.record);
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
 * Replaces the stored web in one transaction. A failure rolls back, so the previous web stays in
 * place; the caller reports `relation_web_stale`. A store that cannot be opened or migrated is
 * deleted and created again, because it is a rebuildable projection. `lifecycle` replaces the
 * lifecycle rows, or `"keep"` keeps the rows of documents that still exist.
 */
export function writeRelationWebStore(
  path: string,
  web: RelationWeb,
  builtAt: string,
  lifecycle: readonly DocumentLifecycleEntry[] | "keep",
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
      } else
        for (const table of [
          "meta",
          "documents",
          "edges",
          "tracked_files",
          "packages",
          "commands",
          "lineage",
        ])
          database.exec(`DELETE FROM ${table}`);
      for (const statement of relationWebIndexes) database.exec(statement);
      insertWeb(database, web, builtAt);
      writeLifecycle(database, web, lifecycle);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  } finally {
    database.close();
  }
}
