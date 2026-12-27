// Brings the stored relation web to a new one by writing only the rows that differ. The rows written
// follow what changed; finding them still reads each stored document row and path once, but no edge.
// It runs inside its caller's transaction.
import type { DatabaseSync } from "node:sqlite";

import type { RelationDocument } from "./relation-web-model.js";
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

function updateDocuments(database: DatabaseSync, web: RelationWeb): void {
  const gone = new Map(
    rows(database, "SELECT * FROM documents").map((row) => [text(row, "path"), row]),
  );
  const removeDocument = database.prepare("DELETE FROM documents WHERE path = ?");
  const removeEdges = database.prepare("DELETE FROM edges WHERE source_document = ?");
  const insertDocument = database.prepare(
    "INSERT INTO documents(path, content_hash, extractor_version, observed_revision, adr, status, truncated, role, historical) VALUES (:path, :content_hash, :extractor_version, :observed_revision, :adr, :status, :truncated, :role, :historical)",
  );
  const insertEdge = database.prepare("INSERT INTO edges VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const document of web.documents.values()) {
    const next = documentRow(document);
    const stored = gone.get(document.path);
    gone.delete(document.path);
    if (stored !== undefined && sameColumns(stored, next, Object.keys(next))) continue;
    removeDocument.run(document.path);
    insertDocument.run(next);
    if (stored !== undefined && sameColumns(stored, next, extractionColumns)) continue;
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
  }
  for (const path of gone.keys()) {
    removeDocument.run(path);
    removeEdges.run(path);
  }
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

/**
 * Makes the stored web equal `web`. Rows are compared with those the caller's transaction sees, so
 * a web another process stored meanwhile is brought to this one too.
 */
export function updateStoredRelationWeb(
  database: DatabaseSync,
  web: RelationWeb,
  builtAt: string,
): void {
  const meta = database.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)");
  meta.run("observedRevision", web.observedRevision ?? "");
  meta.run("builtAt", builtAt);
  updateDocuments(database, web);
  updateTrackedFiles(database, web.trackedFiles);
  replaceWhenDifferent(database, "packages", [...web.packages]);
  replaceWhenDifferent(
    database,
    "commands",
    web.commands.map((name) => [name]),
  );
  replaceWhenDifferent(
    database,
    "lineage",
    web.lineage.map((record) => [record.kind, record.from, record.to ?? null, record.record]),
  );
}
