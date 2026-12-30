// The Markdown links of the stored web's documents, and what the link web (ADR-0551) finds in them.
// A change looks again at the documents it reaches, so it does not read the links of the others.
import type { DatabaseSync } from "node:sqlite";

import {
  buildDocumentLinkWeb,
  type DocumentLink,
  type DocumentLinkWeb,
  type LinkedDocument,
} from "./document-link-web.js";
import { RELATION_WEB_EXTRACTOR_VERSION } from "./relation-web-model.js";
import { integer, PATH_RANGE_END, rows, text } from "./relation-web-store-rows.js";
import { readStoredRelationWeb } from "./relation-web-store-schema.js";
import type { RelationWeb } from "./relation-web.js";

/** The links of one document at one content. */
export interface StoredDocumentLinks {
  contentHash: string;
  links: readonly DocumentLink[];
}

export type StoredLinksByPath = ReadonlyMap<string, StoredDocumentLinks>;

/** What health tells of the link web: every count, and the first few of what it counts. */
export interface StoredLinkFindings {
  documentCount: number;
  linkCount: number;
  /** Documents whose links reached the extraction bound; counts may be low. */
  truncatedCount: number;
  brokenCount: number;
  orphanCount: number;
  broken: { path: string; line: number; target: string }[];
  orphans: string[];
}

const AT = "(SELECT value FROM json_each(?))";

const linkOf = (row: Record<string, unknown>): DocumentLink => ({
  line: integer(row, "line"),
  target: text(row, "target"),
});

/** The links this extractor version found, of every document or of those at `paths`. */
export function storedLinks(
  database: DatabaseSync,
  paths?: readonly string[],
): Map<string, StoredDocumentLinks> {
  const lists = paths === undefined ? [] : [paths];
  const only = (column: string) => (paths === undefined ? "" : `AND ${column} IN ${AT}`);
  const found = new Map<string, { contentHash: string; links: DocumentLink[] }>();
  for (const row of rows(
    database,
    `SELECT path, content_hash FROM link_documents
     WHERE extractor_version = ${RELATION_WEB_EXTRACTOR_VERSION} ${only("path")}`,
    ...lists,
  ))
    found.set(text(row, "path"), { contentHash: text(row, "content_hash"), links: [] });
  for (const row of rows(
    database,
    `SELECT * FROM link_rows WHERE true ${only("source")} ORDER BY rowid`,
    ...lists,
  ))
    found.get(text(row, "source"))?.links.push(linkOf(row));
  return found;
}

/** The links a build may take without reading the text. A store that never kept any gives none. */
export const readStoredLinks = (path: string): StoredLinksByPath =>
  readStoredRelationWeb(path, (database) => storedLinks(database)) ?? new Map();

/**
 * Brings the stored links to `next`, writing only the documents whose text differs. With `paths`
 * the others stay; without it a document that is not in `next` goes.
 */
export function updateStoredLinks(
  database: DatabaseSync,
  next: StoredLinksByPath,
  paths?: readonly string[],
): void {
  const stored = new Map(
    rows(
      database,
      `SELECT path, content_hash, extractor_version FROM link_documents ${paths === undefined ? "" : `WHERE path IN ${AT}`}`,
      ...(paths === undefined ? [] : [paths]),
    ).map((row) => [text(row, "path"), row]),
  );
  const removeDocument = database.prepare("DELETE FROM link_documents WHERE path = ?");
  const removeLinks = database.prepare("DELETE FROM link_rows WHERE source = ?");
  const addDocument = database.prepare("INSERT INTO link_documents VALUES (?, ?, ?, 0, 0, 0, 0)");
  const addLink = database.prepare("INSERT INTO link_rows VALUES (?, ?, ?)");
  const remove = (path: string) => {
    removeDocument.run(path);
    removeLinks.run(path);
  };
  for (const [path, { contentHash, links }] of next) {
    const row = stored.get(path);
    stored.delete(path);
    if (
      row?.["content_hash"] === contentHash &&
      row["extractor_version"] === RELATION_WEB_EXTRACTOR_VERSION
    )
      continue;
    remove(path);
    addDocument.run(path, contentHash, RELATION_WEB_EXTRACTOR_VERSION);
    for (const { line, target } of links) addLink.run(path, line, target);
  }
  for (const path of stored.keys()) remove(path);
}

/** Those of `paths` that are a tracked file or a directory above one. */
export function existingPaths(database: DatabaseSync, paths: Iterable<string>): Set<string> {
  const find = database.prepare(
    `SELECT 1 FROM tracked_files WHERE path = :path
     UNION ALL SELECT 1 FROM tracked_files WHERE path > :first AND path < :last LIMIT 1`,
  );
  const exists = (path: string) =>
    find.get({ path, first: `${path}/`, last: `${path}/${PATH_RANGE_END}` }) !== undefined;
  return new Set([...new Set(paths)].filter(exists));
}

/** The documents that link to one of `targets`. */
const documentsLinking = (database: DatabaseSync, targets: readonly string[]): string[] =>
  rows(database, `SELECT DISTINCT source FROM link_rows WHERE target IN ${AT}`, targets).map(
    (row) => text(row, "source"),
  );

/**
 * The documents whose findings the documents at `paths` decide as they are stored now: themselves,
 * and those they link to. A caller reads it before its change and after it.
 */
export function linkFindingsReach(database: DatabaseSync, paths: readonly string[]): string[] {
  const linked = rows(
    database,
    `SELECT DISTINCT target FROM link_rows WHERE source IN ${AT}`,
    paths,
  ).map((row) => text(row, "target"));
  return [...paths, ...linked];
}

/** Where the current documents at `paths` link, as they are stored. A historical one's never count. */
export const currentLinkTargets = (database: DatabaseSync, paths: readonly string[]): string[] =>
  rows(
    database,
    `SELECT DISTINCT target FROM link_rows WHERE source IN
       (SELECT path FROM link_documents WHERE current = 1 AND path IN ${AT})`,
    paths,
  ).map((row) => text(row, "target"));

/** Stores what `web` finds in `documents`, which are all of them or the only ones it speaks for. */
function storeFindings(
  database: DatabaseSync,
  documents: ReadonlyMap<string, LinkedDocument>,
  web: DocumentLinkWeb,
): void {
  const orphans = new Set(web.orphans);
  const truncated = new Set(web.truncated);
  const update = database.prepare(
    `UPDATE link_documents SET current = :current, links = :links, truncated = :truncated, orphan = :orphan
     WHERE path = :path AND (current, links, truncated, orphan) IS NOT (:current, :links, :truncated, :orphan)`,
  );
  for (const [path, { historical, links }] of documents)
    update.run({
      path,
      current: historical ? 0 : 1,
      links: historical ? 0 : links.length,
      truncated: truncated.has(path) ? 1 : 0,
      orphan: orphans.has(path) ? 1 : 0,
    });
  const insert = database.prepare("INSERT INTO broken_links VALUES (?, ?, ?)");
  for (const { path, line, target } of web.broken) insert.run(path, line, target);
}

/** Finds again what the whole web says of its links. */
export function updateEveryLinkFinding(
  database: DatabaseSync,
  web: RelationWeb,
  links: StoredLinksByPath,
): void {
  const documents = new Map(
    [...web.documents.values()].map(({ path, role, historical }) => [
      path,
      { role, historical, links: links.get(path)?.links ?? [] },
    ]),
  );
  const exists = (path: string) => web.trackedFiles.has(path) || web.directoryFileCounts.has(path);
  database.exec("DELETE FROM broken_links");
  storeFindings(database, documents, buildDocumentLinkWeb({ documents, exists }));
}

/**
 * Finds again what the stored rows say of the links of the documents at `reach`, and of those that
 * link to a path in `moved`, the files and directories that appeared or went. The rule is that of
 * the whole web, over the part of it that decides these documents: their links, what those lead
 * to, and the links of others to them.
 */
export function updateLinkFindings(
  database: DatabaseSync,
  reach: readonly string[],
  moved: readonly string[],
): void {
  const paths = [...new Set([...reach, ...documentsLinking(database, moved)])];
  const linksHere = rows(
    database,
    `SELECT * FROM link_rows WHERE source IN ${AT} ORDER BY rowid`,
    paths,
  );
  const linksToHere = rows(
    database,
    `SELECT * FROM link_rows WHERE target IN ${AT} AND source NOT IN ${AT}`,
    paths,
    paths,
  );
  const links = new Map<string, DocumentLink[]>();
  for (const row of [...linksHere, ...linksToHere]) {
    const source = text(row, "source");
    const known = links.get(source);
    if (known === undefined) links.set(source, [linkOf(row)]);
    else known.push(linkOf(row));
  }
  const documents = new Map(
    rows(database, `SELECT path, role, historical FROM documents WHERE path IN ${AT}`, [
      ...new Set([...paths, ...links.keys()]),
    ]).map((row): [string, LinkedDocument] => [
      text(row, "path"),
      {
        role: text(row, "role"),
        historical: integer(row, "historical") === 1,
        links: links.get(text(row, "path")) ?? [],
      },
    ]),
  );
  const existing = existingPaths(
    database,
    [...links.values()].flatMap((found) => found.map(({ target }) => target)),
  );
  const web = buildDocumentLinkWeb({ documents, exists: (path) => existing.has(path) });
  const here = new Set(paths);
  const remove = database.prepare("DELETE FROM broken_links WHERE path = ?");
  for (const path of here) remove.run(path);
  storeFindings(database, new Map([...documents].filter(([path]) => here.has(path))), {
    ...web,
    broken: web.broken.filter(({ path }) => here.has(path)),
  });
}

/** Those of `paths` that are current canonical documents no other document links, in path order. */
export const unlinkedAmong = (database: DatabaseSync, paths: readonly string[]): string[] =>
  rows(
    database,
    `SELECT path FROM link_documents WHERE orphan = 1 AND path IN ${AT} ORDER BY path`,
    paths,
  ).map((row) => text(row, "path"));

/** Every current canonical document no other document links, in path order. */
export const everyUnlinked = (database: DatabaseSync): string[] =>
  rows(database, "SELECT path FROM link_documents WHERE orphan = 1 ORDER BY path").map((row) =>
    text(row, "path"),
  );

/**
 * Those of `paths` that are current documents and not unlinked, each with the current documents that
 * link it: none for one that needs no link.
 */
export function linkersAmong(
  database: DatabaseSync,
  paths: readonly string[],
): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const row of rows(
    database,
    `SELECT path FROM link_documents WHERE current = 1 AND orphan = 0 AND path IN ${AT}`,
    paths,
  ))
    found.set(text(row, "path"), []);
  for (const row of rows(
    database,
    `SELECT DISTINCT target, source FROM link_rows WHERE target IN ${AT} AND source <> target
       AND source IN (SELECT path FROM link_documents WHERE current = 1)`,
    [...found.keys()],
  ))
    found.get(text(row, "target"))!.push(text(row, "source"));
  return found;
}

/** The counts, and at most `sample` broken links and orphans, each in path order. */
export function readLinkFindings(database: DatabaseSync, sample: number): StoredLinkFindings {
  const [counts] = rows(
    database,
    `SELECT COUNT(*) AS documents, TOTAL(links) AS links, TOTAL(truncated) AS truncated,
       TOTAL(orphan) AS orphans, (SELECT COUNT(*) FROM broken_links) AS broken
     FROM link_documents WHERE current = 1`,
  );
  return {
    documentCount: integer(counts!, "documents"),
    linkCount: integer(counts!, "links"),
    truncatedCount: integer(counts!, "truncated"),
    brokenCount: integer(counts!, "broken"),
    orphanCount: integer(counts!, "orphans"),
    broken: rows(database, `SELECT * FROM broken_links ORDER BY path, rowid LIMIT ${sample}`).map(
      (row) => ({ path: text(row, "path"), ...linkOf(row) }),
    ),
    orphans: rows(
      database,
      `SELECT path FROM link_documents WHERE orphan = 1 ORDER BY path LIMIT ${sample}`,
    ).map((row) => text(row, "path")),
  };
}
