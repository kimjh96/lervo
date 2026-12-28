// The governing index as the relation web store answers it: read for the paths a caller asks about,
// so neither its reader nor a refresh pays for the documents that name other paths.
import type { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";

import {
  governingExclusion,
  governingIndexFromRelationWeb,
  namesCodePath,
  type GoverningIndex,
} from "./document-governing-index.js";
import { storedDerivedBasis } from "./relation-web-derived-basis.js";
import {
  pathNode,
  relationNodeParts,
  type RelationDocument,
  type RelationEdge,
} from "./relation-web-model.js";
import {
  integer,
  PATH_RANGE_END,
  relationDocumentsOf,
  relationEdgeOf,
  rows,
  text,
  type Row,
} from "./relation-web-store-rows.js";
import { readStoredRelationWeb, RELATION_WEB_STATE_PATH } from "./relation-web-store-schema.js";
import type { RelationWebDocuments } from "./relation-web.js";

/** How many paths governing documents name, in all and at or below each level asked about. */
export interface GovernedPathCounts {
  total: number;
  /** Directory or file → the named paths that are it or stand below it. */
  within: Readonly<Record<string, number>>;
}

/** The index for the paths that were asked about: it says nothing of any other path. */
export interface GoverningIndexPart extends GoverningIndex {
  governed: GovernedPathCounts;
}

const AT = "(SELECT value FROM json_each(?))";

const codePathOf = (edge: RelationEdge) => relationNodeParts(edge.to).key;

/** The code paths `documents` name, of those that govern. */
function governedBy(
  documents: Iterable<RelationDocument>,
  recordRoots: readonly string[],
): Set<string> {
  const governed = new Set<string>();
  for (const document of documents)
    if (governingExclusion(document, recordRoots) === null)
      for (const edge of document.edges) if (namesCodePath(edge)) governed.add(codePathOf(edge));
  return governed;
}

/** The documents that name one of `paths`, with the edges that do, and those at `also`. */
function documentsNamingPaths(
  database: DatabaseSync,
  paths: readonly string[],
  also: readonly string[] = [],
): RelationDocument[] {
  const edges = rows(
    database,
    `SELECT * FROM edges WHERE to_node IN ${AT} ORDER BY rowid`,
    paths.map(pathNode),
  );
  const documents = new Set([...edges.map((row) => text(row, "source_document")), ...also]);
  return relationDocumentsOf(
    rows(database, `SELECT * FROM documents WHERE path IN ${AT}`, [...documents]),
    edges,
  );
}

/** The code paths the documents at `paths` name as they are stored now. */
export const governedPathReach = (database: DatabaseSync, paths: readonly string[]): string[] =>
  rows(database, `SELECT * FROM edges WHERE source_document IN ${AT}`, paths)
    .map(relationEdgeOf)
    .filter(namesCodePath)
    .map(codePathOf);

function storeGoverned(
  database: DatabaseSync,
  looked: Iterable<string>,
  governed: ReadonlySet<string>,
): void {
  const add = database.prepare("INSERT OR IGNORE INTO governed_paths VALUES (?)");
  const remove = database.prepare("DELETE FROM governed_paths WHERE path = ?");
  for (const path of new Set(looked)) (governed.has(path) ? add : remove).run(path);
}

/** Finds again which paths the governing documents of the whole web name. */
export function updateEveryGovernedPath(
  database: DatabaseSync,
  web: RelationWebDocuments,
  recordRoots: readonly string[],
): void {
  const governed = governedBy(web.documents.values(), recordRoots);
  const stored = rows(database, "SELECT path FROM governed_paths").map((row) => text(row, "path"));
  storeGoverned(database, [...stored, ...governed], governed);
}

/** Finds again which of the paths at `reach` a governing document names. */
export function updateGovernedPaths(
  database: DatabaseSync,
  reach: readonly string[],
  recordRoots: readonly string[],
): void {
  const paths = [...new Set(reach)];
  storeGoverned(database, paths, governedBy(documentsNamingPaths(database, paths), recordRoots));
}

/** `path` and every directory above it. */
function levelsOf(path: string): string[] {
  const segments = path.replace(/\/$/u, "").split("/");
  return segments.map((_, index) => segments.slice(0, index + 1).join("/"));
}

function governedPathCounts(database: DatabaseSync, levels: readonly string[]): GovernedPathCounts {
  const [total] = rows(database, "SELECT COUNT(*) AS paths FROM governed_paths");
  const within = database.prepare(
    "SELECT COUNT(*) AS paths FROM governed_paths WHERE path = ? OR (path > ? AND path < ?)",
  );
  return {
    total: integer(total!, "paths"),
    within: Object.fromEntries(
      levels.map((level) => [
        level,
        integer(within.get(level, `${level}/`, `${level}/${PATH_RANGE_END}`) as Row, "paths"),
      ]),
    ),
  };
}

/**
 * The governing index of the checkout at `root` for `paths`: each of them, and every directory above
 * it, has the entries the index over the whole web would give it. `documents` are those the caller
 * asks about by path; the part names each that governs. Null, so what governs is unknown, when no
 * web is stored, or when what was derived from it is not that of its rows; the next look at the link
 * web brings it to them.
 */
export function readGoverningIndex(
  root: string,
  asked: { paths: readonly string[]; documents?: readonly string[] },
): GoverningIndexPart | null {
  return readStoredRelationWeb(resolve(root, RELATION_WEB_STATE_PATH), (database) => {
    const recordRoots = storedDerivedBasis(database)?.recordRoots;
    if (recordRoots === undefined || recordRoots === null) return null;
    const levels = [...new Set(asked.paths.flatMap(levelsOf))];
    const documents = documentsNamingPaths(database, levels, asked.documents);
    return {
      ...governingIndexFromRelationWeb(
        { documents: new Map(documents.map((document) => [document.path, document])) },
        recordRoots,
      ),
      governed: governedPathCounts(database, levels),
    };
  });
}
