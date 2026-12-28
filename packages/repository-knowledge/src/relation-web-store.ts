import type { DatabaseSync } from "node:sqlite";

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
import type { RecordRootsReading } from "./document-record-roots.js";
import type { StoredLinksByPath } from "./link-web-store.js";
import { storedDerivedBasis, storeDerivedBasis } from "./relation-web-derived-basis.js";
import { deriveFromWholeWeb } from "./relation-web-derived-rows.js";
import type { RelationWebChangeBasis } from "./relation-web-change-basis.js";
import { readStoredRelationWeb, storedRevision } from "./relation-web-store-schema.js";

export { RELATION_WEB_STATE_PATH } from "./relation-web-store-schema.js";
import { writeStoredRelationWeb } from "./relation-web-store-transaction.js";
import {
  updateRelationDocumentFiles,
  type RelationDocumentFile,
} from "./relation-web-store-files.js";
import { updateStoredRelationWeb } from "./relation-web-store-update.js";
import {
  assembleRelationWeb,
  type RelationWeb,
  type RelationWebDocuments,
} from "./relation-web.js";

const storedDocuments = (database: DatabaseSync) =>
  relationDocumentsOf(
    rows(database, "SELECT * FROM documents"),
    rows(database, "SELECT * FROM edges ORDER BY rowid"),
  );

const storedCommands = (database: DatabaseSync) =>
  rows(database, "SELECT name FROM commands").map((row) => text(row, "name"));

/**
 * Reads the stored web. A missing, unreadable, or differently versioned store is null, so the
 * caller extracts every document again; the store holds nothing that cannot be rebuilt.
 */
export function readRelationWebStore(path: string): RelationWeb | null {
  return readStoredRelationWeb(path, (database) =>
    assembleRelationWeb({
      documents: storedDocuments(database),
      trackedFiles: rows(database, "SELECT path FROM tracked_files").map((row) =>
        text(row, "path"),
      ),
      packages: rows(database, "SELECT name, directory FROM packages").map(relationPackageOf),
      commands: storedCommands(database),
      lineage: rows(database, "SELECT * FROM lineage").map(relationLineageOf),
      observedRevision: storedRevision(database),
    }),
  );
}

/** What a new build takes from the stored web. Its indexes are left out: the build makes its own. */
export interface RelationWebBuildBase extends RelationWebDocuments {
  commands: readonly string[];
}

/** The stored web as a new build takes it, or null where `readRelationWebStore` gives null. */
export function readRelationWebBuildBase(path: string): RelationWebBuildBase | null {
  return readStoredRelationWeb(path, (database) => ({
    documents: new Map(storedDocuments(database).map((document) => [document.path, document])),
    commands: storedCommands(database),
  }));
}

/** The revision the stored web describes, without reading the web. Null is no web or no revision. */
export function readRelationWebRevision(path: string): string | null {
  return readStoredRelationWeb(path, storedRevision);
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

/** What a build knows beside its web, for the refreshes and readings after it. */
export interface RelationWebBuildFacts {
  /** What is known of the documents' files, naming the bytes they were read from. */
  files: ReadonlyMap<string, RelationDocumentFile>;
  /** Lets the next refresh look only at what changed; without it that one looks at every file. */
  basis: RelationWebChangeBasis | null;
  /** The Markdown links of every document of the web. */
  links: StoredLinksByPath;
  /** The folders whose documents are records, or why they are not known. */
  recordRoots: RecordRootsReading;
}

/**
 * Brings the stored web to `web` in one transaction (`writeStoredRelationWeb`), writing only the
 * rows that differ (`relation-web-store-update.ts`). `lifecycle` replaces the lifecycle rows, or
 * `"keep"` keeps the rows of documents that still exist. Without `facts` the stored files stay,
 * because they name the bytes they were read from, and what governs or is linked is unknown until
 * a refresh that has them.
 */
export function writeRelationWebStore(
  path: string,
  web: RelationWeb,
  builtAt: string,
  lifecycle: readonly DocumentLifecycleEntry[] | "keep",
  facts?: RelationWebBuildFacts,
): void {
  writeStoredRelationWeb(path, (database) => {
    const last = storedDerivedBasis(database);
    updateStoredRelationWeb(database, web, builtAt, facts?.basis ?? null);
    writeLifecycle(database, web, lifecycle);
    if (facts === undefined) {
      storeDerivedBasis(database, null);
      return;
    }
    const { files, links, recordRoots } = facts;
    updateRelationDocumentFiles(database, files);
    deriveFromWholeWeb(database, web, { links, recordRoots, last, builtAt });
  });
}
