// The amendments the amended document does not name back (ADR-0880), kept with the stored web, so
// that a change looks again only at the documents whose amendments it can settle or bring.
import type { DatabaseSync } from "node:sqlite";

import { missingAmendmentBacklinks } from "./document-reverse-headers.js";
import { adrNode, pathNode, relationNodeParts } from "./relation-web-model.js";
import { documentsWithTargets } from "./relation-web-neighborhood.js";
import { optionalText, rows, text } from "./relation-web-store-rows.js";
import { assembleRelationWeb, type RelationWeb } from "./relation-web.js";

export interface MissingBacklink {
  /** The amending record. */
  path: string;
  /** The amended document that does not name it. */
  target: string;
}

const AT = "(SELECT value FROM json_each(?))";
const AMENDS = "SELECT * FROM edges WHERE kind = 'amends' AND";

/** The documents at `paths` or carrying one of `numbers`, with the number each carries. */
const carriers = (database: DatabaseSync, paths: readonly string[], numbers: readonly string[]) =>
  rows(
    database,
    `SELECT path, adr FROM documents WHERE path IN ${AT}
     UNION SELECT path, adr FROM documents WHERE adr IN ${AT}`,
    paths,
    numbers,
  ).map((row) => ({ path: text(row, "path"), adr: optionalText(row, "adr") }));

const numbersOf = (documents: readonly { adr: string | null }[]) => [
  ...new Set(documents.flatMap(({ adr }) => adr ?? [])),
];

/**
 * The documents whose missing back-links the documents at `paths` decide as they are stored now:
 * themselves, and those they amend. A number names a document only while one document carries it,
 * so every document that shares one counts too. A caller reads it before its change and after it.
 */
export function missingBacklinkReach(database: DatabaseSync, paths: readonly string[]): string[] {
  const own = carriers(database, paths, []);
  const sharing = carriers(database, paths, numbersOf(own));
  const documents = [...new Set([...paths, ...sharing.map(({ path }) => path)])];
  const amended = rows(database, `${AMENDS} source_document IN ${AT}`, documents).map((row) =>
    relationNodeParts(text(row, "to_node")),
  );
  const keysOf = (wanted: string) =>
    amended.filter(({ kind }) => kind === wanted).map(({ key }) => key);
  return [
    ...documents,
    ...carriers(database, keysOf("path"), keysOf("adr")).map(({ path }) => path),
  ];
}

/**
 * The part of the stored web that decides which amendments of `targets` are not named back: these,
 * the documents that amend them, and every document that carries a number of one of either.
 */
function webAround(database: DatabaseSync, targets: readonly string[]): RelationWeb {
  const nodes = [
    ...targets.map(pathNode),
    ...numbersOf(carriers(database, targets, [])).map(adrNode),
  ];
  const amending = rows(database, `${AMENDS} to_node IN ${AT}`, nodes).map((row) =>
    text(row, "source_document"),
  );
  return assembleRelationWeb({
    documents: documentsWithTargets(database, [...new Set([...targets, ...amending])]),
    trackedFiles: [],
    packages: [],
    commands: [],
    lineage: [],
    observedRevision: null,
  });
}

function insertMissing(database: DatabaseSync, missing: readonly MissingBacklink[]): void {
  const insert = database.prepare(
    "INSERT OR IGNORE INTO missing_backlinks(path, target) VALUES (?, ?)",
  );
  for (const { path, target } of missing) insert.run(path, target);
}

/** Finds the missing back-links of the whole web again. */
export function updateEveryMissingBacklink(database: DatabaseSync, web: RelationWeb): void {
  database.exec("DELETE FROM missing_backlinks");
  insertMissing(database, missingAmendmentBacklinks(web));
}

/** Finds those of the documents at `reach` again, by the same rule over the part that decides them. */
export function updateMissingBacklinks(database: DatabaseSync, reach: readonly string[]): void {
  const targets = [...new Set(reach)];
  const remove = database.prepare("DELETE FROM missing_backlinks WHERE target = ?");
  for (const target of targets) remove.run(target);
  const here = new Set(targets);
  insertMissing(
    database,
    missingAmendmentBacklinks(webAround(database, targets)).filter(({ target }) =>
      here.has(target),
    ),
  );
}

/** How many there are, and the first `sample` of them by amending record. */
export function readMissingBacklinks(
  database: DatabaseSync,
  sample: number,
): { count: number; first: MissingBacklink[] } {
  const [count] = rows(database, "SELECT COUNT(*) AS missing FROM missing_backlinks");
  return {
    count: Number(count!["missing"]),
    first: rows(
      database,
      `SELECT * FROM missing_backlinks ORDER BY path, target LIMIT ${sample}`,
    ).map((row) => ({ path: text(row, "path"), target: text(row, "target") })),
  };
}
