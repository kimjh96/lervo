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
import type { RelationWebChangeBasis } from "./relation-web-change-basis.js";
import { readStoredRelationWeb, storedRevision } from "./relation-web-store-schema.js";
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

/** Repository-relative location of the private, rebuildable relation web (ADR-0562). */
export const RELATION_WEB_STATE_PATH = ".lervo/state/relation-web.sqlite";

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

/**
 * Brings the stored web to `web` in one transaction (`writeStoredRelationWeb`), writing only the
 * rows that differ (`relation-web-store-update.ts`). `lifecycle` replaces the lifecycle rows, or
 * `"keep"` keeps the rows of documents that still exist. `files` replaces what is known of the
 * documents' files; without it that stays, because it names the bytes it was read from. `basis` lets
 * the next refresh look only at what changed; without it that one looks at every file.
 */
export function writeRelationWebStore(
  path: string,
  web: RelationWeb,
  builtAt: string,
  lifecycle: readonly DocumentLifecycleEntry[] | "keep",
  files?: ReadonlyMap<string, RelationDocumentFile>,
  basis: RelationWebChangeBasis | null = null,
): void {
  writeStoredRelationWeb(path, (database) => {
    updateStoredRelationWeb(database, web, builtAt, basis);
    writeLifecycle(database, web, lifecycle);
    if (files !== undefined) updateRelationDocumentFiles(database, files);
  });
}
