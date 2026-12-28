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

type SmallTable = "packages" | "commands" | "lineage";
type SmallTableRows = readonly (readonly (string | null)[])[];

/** Whether a small table holds `next`, in the same order. */
function sameTable(database: DatabaseSync, table: SmallTable, next: SmallTableRows): boolean {
  const stored = rows(database, `SELECT * FROM ${table} ORDER BY rowid`).map((row) =>
    Object.values(row),
  );
  return JSON.stringify(stored) === JSON.stringify(next);
}

function replaceWhenDifferent(
  database: DatabaseSync,
  table: SmallTable,
  next: SmallTableRows,
): void {
  if (sameTable(database, table, next)) return;
  database.exec(`DELETE FROM ${table}`);
  for (const values of next)
    database
      .prepare(`INSERT INTO ${table} VALUES (${values.map(() => "?").join(", ")})`)
      .run(...values);
}

const lineageRows = (lineage: readonly RelationLineageRecord[]): SmallTableRows =>
  lineage.map((record) => [record.kind, record.from, record.to ?? null, record.record]);

/** What a refresh found at the paths that may have changed. */
export interface ChangedRelationRows {
  /** Every looked-at path → whether the checkout lists it. */
  paths: ReadonlyMap<string, boolean>;
  /** The documents at those paths. A looked-at path without one holds no document now. */
  documents: readonly RelationDocument[];
  lineage: readonly RelationLineageRecord[];
}

/**
 * The paths of `changed` whose stored rows differ from it: a document of another extraction or
 * classification, or a file listed on one side only. The others were looked at because they may
 * have changed, and did not.
 */
export function differingPaths(database: DatabaseSync, changed: ChangedRelationRows): string[] {
  const paths = [...changed.paths.keys()];
  const at = (table: "documents" | "tracked_files") =>
    rowsByPath(
      rows(
        database,
        `SELECT * FROM ${table} WHERE path IN (SELECT value FROM json_each(?))`,
        paths,
      ),
    );
  const stored = at("documents");
  const listed = at("tracked_files");
  const documents = new Map(changed.documents.map((document) => [document.path, document]));
  return paths.filter((path) => {
    if (listed.has(path) !== changed.paths.get(path)) return true;
    const row = stored.get(path);
    const document = documents.get(path);
    if (row === undefined || document === undefined) return (row ?? document) !== undefined;
    const next = documentRow(document);
    return !sameColumns(row, next, Object.keys(next));
  });
}

/** Whether the store holds these reviewed moves and removals already. */
export const storedLineageIs = (
  database: DatabaseSync,
  lineage: readonly RelationLineageRecord[],
): boolean => sameTable(database, "lineage", lineageRows(lineage));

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
  replaceWhenDifferent(database, "lineage", lineageRows(changed.lineage));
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
  replaceWhenDifferent(database, "lineage", lineageRows(web.lineage));
}
