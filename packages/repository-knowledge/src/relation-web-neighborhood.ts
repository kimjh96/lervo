import type { DatabaseSync } from "node:sqlite";

import {
  relationAncestors,
  relationChangedDirectories,
  removedDirectories,
} from "./relation-web-directories.js";
import {
  adrNode,
  packageNode,
  pathNode,
  relationNodeParts,
  type RelationDocument,
  type RelationWorkspacePackage,
} from "./relation-web-model.js";
import {
  integer,
  optionalText,
  relationDocumentsOf,
  relationLineageOf,
  relationPackageOf,
  rows,
  text,
  type Row,
} from "./relation-web-store-rows.js";
import { readStoredRelationWeb, storedRevision } from "./relation-web-store-schema.js";
import {
  assembleRelationWeb,
  type RelationWeb,
  type RelationWebDocuments,
} from "./relation-web.js";

/** The paths a commit changes, by whether they still exist. */
export interface RelationNeighborhoodChange {
  changedPaths: readonly string[];
  deletedPaths: readonly string[];
}

/** The highest character a path below a directory can start with, for a primary-key range. */
const RANGE_END = "\u{10FFFF}";

/** Tracked files below each directory above a deleted path, counted on the primary key. */
function countsAbove(database: DatabaseSync, deleted: readonly string[]): Map<string, number> {
  const count = database.prepare(
    "SELECT COUNT(*) AS files FROM tracked_files WHERE path > ? AND path < ?",
  );
  const directories = new Set(deleted.flatMap(relationAncestors));
  return new Map(
    [...directories].map((directory) => [
      directory,
      integer(count.get(`${directory}/`, `${directory}/${RANGE_END}`) as Row, "files"),
    ]),
  );
}

/** The documents with an edge that has one of `nodes` at either end. */
export function documentsNaming(database: DatabaseSync, nodes: readonly string[]): string[] {
  return rows(
    database,
    `SELECT source_document FROM edges WHERE to_node IN (SELECT value FROM json_each(?))
     UNION SELECT source_document FROM edges WHERE from_node IN (SELECT value FROM json_each(?))`,
    nodes,
    nodes,
  ).map((row) => text(row, "source_document"));
}

/** The `adr:` nodes of the deleted documents, which other documents name them by. */
function adrNumbers(database: DatabaseSync, deleted: readonly string[]): string[] {
  return rows(
    database,
    "SELECT DISTINCT adr FROM documents WHERE adr IS NOT NULL AND path IN (SELECT value FROM json_each(?))",
    deleted,
  ).map((row) => text(row, "adr"));
}

/**
 * The documents `paths` with all their edges, and the documents they name without theirs. Every
 * document carrying a number that one of these or `numbers` carries is there too, because a number
 * names a document only when a single one carries it.
 */
function documentsWithTargets(
  database: DatabaseSync,
  paths: readonly string[],
  numbers: readonly string[] = [],
): RelationDocument[] {
  const edgeRows = rows(
    database,
    "SELECT * FROM edges WHERE source_document IN (SELECT value FROM json_each(?)) ORDER BY rowid",
    paths,
  );
  const namedPaths = edgeRows.flatMap((row) => {
    const { kind, key } = relationNodeParts(text(row, "to_node"));
    return kind === "path" ? [key] : [];
  });
  const named = [...new Set([...paths, ...namedPaths])];
  const documentRows = rows(
    database,
    "SELECT * FROM documents WHERE path IN (SELECT value FROM json_each(?))",
    named,
  );
  const seen = new Set(documentRows.map((row) => text(row, "path")));
  const carried = documentRows.flatMap((row) => optionalText(row, "adr") ?? []);
  const carriers = rows(
    database,
    "SELECT * FROM documents WHERE adr IN (SELECT value FROM json_each(?))",
    [...new Set([...numbers, ...carried])],
  ).filter((row) => !seen.has(text(row, "path")));
  return relationDocumentsOf([...documentRows, ...carriers], edgeRows);
}

/** The stored packages at `directories`. */
export function relationPackagesAt(
  database: DatabaseSync,
  directories: readonly string[],
): RelationWorkspacePackage[] {
  return rows(
    database,
    "SELECT name, directory FROM packages WHERE directory IN (SELECT value FROM json_each(?))",
    directories,
  ).map(relationPackageOf);
}

/** The documents `paths` with their edges and what these name, to derive which are summaries. */
export function relationDocumentsAt(
  database: DatabaseSync,
  paths: readonly string[],
): RelationWebDocuments {
  const documents = documentsWithTargets(database, paths);
  return { documents: new Map(documents.map((document) => [document.path, document])) };
}

/**
 * ADR-0716 section 3: the part of the stored web that decides which documents a commit makes
 * suspect, so the commit check costs what the commit changes and not what the repository holds.
 * `documentFreshnessCommitSuspicions` gives the same answer on it as on the whole web. It holds:
 *
 * - the changed documents and every document naming a changed path, a directory above one, or what
 *   the change removed, each with all its edges;
 * - when something was removed, the documents linking those that named it, for the summary rule;
 * - the documents all of these name, without their edges, for whether they exist and are historical;
 * - the tracked files and directory counts of the deleted paths only, and no command.
 *
 * It answers nothing else: a caller that needs new header declarations adds
 * `relationHeaderReach`, and one that needs commands or statistics reads the whole web. A missing,
 * unreadable, or differently versioned store is null.
 */
export function readRelationWebNeighborhood(
  path: string,
  change: RelationNeighborhoodChange,
): RelationWeb | null {
  return readStoredRelationWeb(path, (database) => relationWebNeighborhood(database, change));
}

/** `readRelationWebNeighborhood` on an open store, with the documents `also` and all their edges. */
export function relationWebNeighborhood(
  database: DatabaseSync,
  change: RelationNeighborhoodChange,
  also: readonly string[] = [],
): RelationWeb {
  const deleted = change.deletedPaths;
  const trackedFiles = rows(
    database,
    "SELECT path FROM tracked_files WHERE path IN (SELECT value FROM json_each(?))",
    deleted,
  ).map((row) => text(row, "path"));
  const directoryFileCounts = countsAbove(database, deleted);
  const removed = new Set([
    ...deleted,
    ...removedDirectories(
      { trackedFiles: new Set(trackedFiles), directoryFileCounts },
      new Set(deleted),
    ),
  ]);
  const packages = rows(database, "SELECT name, directory FROM packages").map(relationPackageOf);
  const numbers = adrNumbers(database, deleted);
  const removedNodes = [
    ...[...removed].map(pathNode),
    ...packages.filter((item) => removed.has(item.directory)).map((item) => packageNode(item.name)),
    ...numbers.map(adrNode),
  ];
  const changedNodes = [...change.changedPaths, ...deleted]
    .flatMap((item) => [item, ...relationChangedDirectories(item)])
    .map(pathNode);
  const namingRemoved = removedNodes.length === 0 ? [] : documentsNaming(database, removedNodes);
  const connected = [
    ...new Set([
      ...change.changedPaths,
      ...also,
      ...documentsNaming(database, [...new Set(changedNodes)]),
      ...namingRemoved,
      ...(namingRemoved.length === 0 ? [] : documentsNaming(database, namingRemoved.map(pathNode))),
    ]),
  ];
  const found = documentsWithTargets(database, [...connected, ...deleted], numbers);
  const web = assembleRelationWeb({
    documents: found,
    trackedFiles,
    packages,
    commands: [],
    lineage: rows(
      database,
      "SELECT * FROM lineage WHERE from_path IN (SELECT value FROM json_each(?))",
      [...removed],
    ).map(relationLineageOf),
    observedRevision: storedRevision(database),
  });
  return { ...web, directoryFileCounts };
}
