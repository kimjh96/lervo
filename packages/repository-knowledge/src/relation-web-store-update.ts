// Brings the stored relation web to a new one by writing only the rows that differ. A refresh that
// knows which paths may have changed reads the rows of those alone; one that built the whole web
// reads each stored document row and path once, but no edge.
// It runs inside its caller's transaction.
import type { DatabaseSync } from "node:sqlite";

import { updateStoredBuild, type RelationWebChangeBasis } from "./relation-web-change-basis.js";
import type { RelationDocument, RelationLineageRecord } from "./relation-web-model.js";
import { rows, text, type Row } from "./relation-web-store-rows.js";
import type { RelationWeb } from "./relation-web.js";

type StoredValues = Readonly<Record<string, string | number | null>>;

/** One document as its row holds it, by column. */
function documentRow(document: RelationDocument): StoredValues {
  return {
    path: document.path,
    content_hash: document.contentHash,
    extractor_version: document.extractorVersion,
    observed_revision: document.observedRevision,
    adr: document.adr,
    status: document.status,
    truncated: document.truncated ? 1 : 0,
    role: document.role,
    historical: document.historical ? 1 : 0,
  };
}

/** The columns that name one extraction. Documents that agree on them have the same edges. */
const extractionColumns = ["content_hash", "extractor_version", "observed_revision"];

const sameColumns = (stored: Row, next: StoredValues, columns: readonly string[]) =>
  columns.every((column) => stored[column] === next[column]);

/** Writes and removes one document with its edges. */
function documentWriter(database: DatabaseSync) {
  const removeDocument = database.prepare("DELETE FROM documents WHERE path = ?");
  const removeEdges = database.prepare("DELETE FROM edges WHERE source_document = ?");
  const insertDocument = database.prepare(
    "INSERT INTO documents(path, content_hash, extractor_version, observed_revision, adr, status, truncated, role, historical) VALUES (:path, :content_hash, :extractor_version, :observed_revision, :adr, :status, :truncated, :role, :historical)",
  );
  const insertEdge = database.prepare("INSERT INTO edges VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  return {
    /** Brings the row and edges of `document` to it; `stored` is its row now, if it has one. */
    put(document: RelationDocument, stored: Row | undefined): void {
      const next = documentRow(document);
      if (stored !== undefined && sameColumns(stored, next, Object.keys(next))) return;
      removeDocument.run(document.path);
      insertDocument.run(next);
      if (stored !== undefined && sameColumns(stored, next, extractionColumns)) return;
      removeEdges.run(document.path);
      // Readers take one document's edges in row order, so they are written together.
      for (const { evidence, ...edge } of document.edges)
        insertEdge.run(
          evidence.sourceDocument,
          edge.kind,
          edge.from,
          edge.to,
          evidence.line,
          evidence.strength,
          evidence.extractorVersion,
          evidence.observedRevision,
          edge.part ?? null,
        );
    },
    remove(path: string): void {
      removeDocument.run(path);
      removeEdges.run(path);
    },
  };
}

const rowsByPath = (found: readonly Row[]) => new Map(found.map((row) => [text(row, "path"), row]));

function updateDocuments(database: DatabaseSync, web: RelationWeb): void {
  const gone = rowsByPath(rows(database, "SELECT * FROM documents"));
  const writer = documentWriter(database);
  for (const document of web.documents.values()) {
    writer.put(document, gone.get(document.path));
    gone.delete(document.path);
  }
  for (const path of gone.keys()) writer.remove(path);
}

function updateTrackedFiles(database: DatabaseSync, files: Iterable<string>): void {
  const gone = new Set(
    rows(database, "SELECT path FROM tracked_files").map((row) => text(row, "path")),
  );
  const insert = database.prepare("INSERT INTO tracked_files VALUES (?)");
  for (const path of files) if (!gone.delete(path)) insert.run(path);
  const remove = database.prepare("DELETE FROM tracked_files WHERE path = ?");
  for (const path of gone) remove.run(path);
}

/** Replaces the rows of a small table when they are not already `next`, in the same order. */
function replaceWhenDifferent(
  database: DatabaseSync,
  table: "packages" | "commands" | "lineage",
  next: readonly (readonly (string | null)[])[],
): void {
  const stored = rows(database, `SELECT * FROM ${table} ORDER BY rowid`).map((row) =>
    Object.values(row),
  );
  if (JSON.stringify(stored) === JSON.stringify(next)) return;
  database.exec(`DELETE FROM ${table}`);
  for (const values of next)
    database
      .prepare(`INSERT INTO ${table} VALUES (${values.map(() => "?").join(", ")})`)
      .run(...values);
}

function updateStoredLineage(
  database: DatabaseSync,
  lineage: readonly RelationLineageRecord[],
): void {
  replaceWhenDifferent(
    database,
    "lineage",
    lineage.map((record) => [record.kind, record.from, record.to ?? null, record.record]),
  );
}

/** What a refresh found at the paths that may have changed. */
export interface ChangedRelationRows {
  /** Every looked-at path → whether the checkout lists it. */
  paths: ReadonlyMap<string, boolean>;
  /** The documents at those paths. A looked-at path without one holds no document now. */
  documents: readonly RelationDocument[];
  lineage: readonly RelationLineageRecord[];
}

/**
 * Makes the stored web equal the checkout at the paths of `changed`, reading no other row. The
 * packages and commands stay: a change to either builds the whole web.
 */
export function updateChangedRelationRows(
  database: DatabaseSync,
  changed: ChangedRelationRows,
): void {
  const paths = [...changed.paths.keys()];
  const gone = rowsByPath(
    rows(database, "SELECT * FROM documents WHERE path IN (SELECT value FROM json_each(?))", paths),
  );
  const writer = documentWriter(database);
  const removed = new Set(paths);
  for (const document of changed.documents) {
    writer.put(document, gone.get(document.path));
    gone.delete(document.path);
    removed.delete(document.path);
  }
  for (const path of gone.keys()) writer.remove(path);
  const removeLifecycle = database.prepare("DELETE FROM lifecycle WHERE path = ?");
  for (const path of removed) removeLifecycle.run(path);
  const list = database.prepare("INSERT OR IGNORE INTO tracked_files VALUES (?)");
  const unlist = database.prepare("DELETE FROM tracked_files WHERE path = ?");
  for (const [path, listed] of changed.paths) (listed ? list : unlist).run(path);
  updateStoredLineage(database, changed.lineage);
}

/**
 * Makes the stored web equal `web`. Rows are compared with those the caller's transaction sees, so
 * a web another process stored meanwhile is brought to this one too.
 */
export function updateStoredRelationWeb(
  database: DatabaseSync,
  web: RelationWeb,
  builtAt: string,
  basis: RelationWebChangeBasis | null,
): void {
  updateStoredBuild(database, { observedRevision: web.observedRevision, builtAt, basis });
  updateDocuments(database, web);
  updateTrackedFiles(database, web.trackedFiles);
  replaceWhenDifferent(database, "packages", [...web.packages]);
  replaceWhenDifferent(
    database,
    "commands",
    web.commands.map((name) => [name]),
  );
  updateStoredLineage(database, web.lineage);
}
