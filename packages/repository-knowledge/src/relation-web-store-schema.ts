import { lstatSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

import { openSqliteDatabase, SQLITE_BUSY_TIMEOUT_MS } from "@lervo/sqlite-connection";

import { integer, rows, text, type Row } from "./relation-web-store-rows.js";

/** Repository-relative location of the private, rebuildable relation web (ADR-0562). */
export const RELATION_WEB_STATE_PATH = ".lervo/state/relation-web.sqlite";

/**
 * Bumped when a table changes; a different stored version is discarded and rebuilt. Version 2 adds
 * the document lifecycle table, which is rebuilt from the lifecycle record and the web.
 */
export const RELATION_WEB_SCHEMA_VERSION = 2;

export const relationWebTables = [
  "CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  "CREATE TABLE documents(path TEXT PRIMARY KEY, content_hash TEXT NOT NULL, extractor_version INTEGER NOT NULL, observed_revision TEXT, adr TEXT, status TEXT, truncated INTEGER NOT NULL, role TEXT NOT NULL, historical INTEGER NOT NULL)",
  "CREATE TABLE edges(source_document TEXT NOT NULL, kind TEXT NOT NULL, from_node TEXT NOT NULL, to_node TEXT NOT NULL, line INTEGER NOT NULL, strength TEXT NOT NULL, extractor_version INTEGER NOT NULL, observed_revision TEXT, part TEXT)",
  "CREATE TABLE tracked_files(path TEXT PRIMARY KEY)",
  "CREATE TABLE packages(name TEXT PRIMARY KEY, directory TEXT NOT NULL)",
  "CREATE TABLE commands(name TEXT PRIMARY KEY)",
  "CREATE TABLE lineage(kind TEXT NOT NULL, from_path TEXT NOT NULL, to_path TEXT, record TEXT NOT NULL)",
  "CREATE TABLE lifecycle(path TEXT PRIMARY KEY, state TEXT NOT NULL, reasons TEXT NOT NULL, assessed_revision TEXT, verified_revision TEXT, superseded_parts TEXT NOT NULL)",
];

/**
 * Created on every write when absent. None changes a row another release reads, so a store written
 * before one was added stays valid and no document is extracted again for it: the next write adds
 * it. Until then a query scans where an index would serve, and every document is read, because no
 * file is known unchanged and no links are kept.
 */
export const relationWebAdditions = [
  "CREATE TABLE IF NOT EXISTS document_files(path TEXT PRIMARY KEY, stamp TEXT NOT NULL, content_hash TEXT NOT NULL, marked_historical INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS governed_paths(path TEXT PRIMARY KEY)",
  "CREATE TABLE IF NOT EXISTS link_documents(path TEXT PRIMARY KEY, content_hash TEXT NOT NULL, extractor_version INTEGER NOT NULL, current INTEGER NOT NULL, links INTEGER NOT NULL, truncated INTEGER NOT NULL, orphan INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS link_rows(source TEXT NOT NULL, line INTEGER NOT NULL, target TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS broken_links(path TEXT NOT NULL, line INTEGER NOT NULL, target TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS missing_backlinks(target TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY (target, path))",
  "CREATE INDEX IF NOT EXISTS link_rows_by_source ON link_rows(source)",
  "CREATE INDEX IF NOT EXISTS link_rows_by_target ON link_rows(target)",
  "CREATE INDEX IF NOT EXISTS broken_links_by_path ON broken_links(path)",
  "CREATE INDEX IF NOT EXISTS link_orphans ON link_documents(path) WHERE orphan = 1",
  // An earlier release kept the links here; `link_rows` holds them by their targets too.
  "DROP TABLE IF EXISTS document_links",
  "CREATE INDEX IF NOT EXISTS documents_by_adr ON documents(adr)",
  "CREATE INDEX IF NOT EXISTS edges_by_source ON edges(source_document)",
  "CREATE INDEX IF NOT EXISTS edges_by_target ON edges(to_node)",
  "CREATE INDEX IF NOT EXISTS edges_by_origin ON edges(from_node)",
];

export function storedVersion(database: DatabaseSync): number {
  return integer(database.prepare("PRAGMA user_version").get() as Row, "user_version");
}

/** The revision the stored web was built at, or null when it was built without one. */
export function storedRevision(database: DatabaseSync): string | null {
  const [row] = rows(database, "SELECT value FROM meta WHERE key = 'observedRevision'");
  const revision = row === undefined ? "" : text(row, "value");
  return revision === "" ? null : revision;
}

/**
 * Runs `read` on the stored web, every statement in one snapshot, so a web replaced meanwhile is
 * never mixed with the one being read. A missing, unreadable, or differently versioned store is
 * null.
 */
export function readStoredRelationWeb<T>(
  path: string,
  read: (database: DatabaseSync) => T,
): T | null {
  let database: DatabaseSync | undefined;
  try {
    if (!lstatSync(path).isFile()) return null;
    database = openSqliteDatabase(path, { busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS, readOnly: true });
    database.exec("BEGIN");
    return storedVersion(database) === RELATION_WEB_SCHEMA_VERSION ? read(database) : null;
  } catch {
    return null;
  } finally {
    database?.close();
  }
}
