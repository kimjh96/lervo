// The documents a header declaration reaches in the stored relation web.
import type { DatabaseSync } from "node:sqlite";

import { adrNode, pathNode, relationNodeParts } from "./relation-web-model.js";
import { documentsNaming } from "./relation-web-neighborhood.js";
import { optionalText, rows, text } from "./relation-web-store-rows.js";
import { relationHeaderEdgeKinds } from "./relation-web-suspects.js";

/**
 * The documents that decide what the header declarations of `changedPaths` make suspect, for
 * `relationWebNeighborhood` to hold with their edges: both ends of each declaration, the documents
 * naming either one by its path or number, and, for the summary rule, those linking any of these.
 */
export function relationHeaderReach(
  database: DatabaseSync,
  changedPaths: readonly string[],
): string[] {
  const ends = rows(
    database,
    `SELECT from_node, to_node FROM edges WHERE source_document IN (SELECT value FROM json_each(?))
     AND kind IN (SELECT value FROM json_each(?))`,
    changedPaths,
    [...relationHeaderEdgeKinds],
  )
    .flatMap((row) => [text(row, "from_node"), text(row, "to_node")])
    .map(relationNodeParts);
  if (ends.length === 0) return [];
  const keys = (kind: string) => [
    ...new Set(ends.flatMap((end) => (end.kind === kind ? [end.key] : []))),
  ];
  const declared = rows(
    database,
    `SELECT path, adr FROM documents WHERE path IN (SELECT value FROM json_each(?))
     UNION SELECT path, adr FROM documents WHERE adr IN (SELECT value FROM json_each(?))`,
    keys("path"),
    keys("adr"),
  );
  const paths = declared.map((row) => text(row, "path"));
  const numbers = new Set(declared.flatMap((row) => optionalText(row, "adr") ?? []));
  const reached = [
    ...new Set([
      ...paths,
      ...documentsNaming(database, [...paths.map(pathNode), ...[...numbers].map(adrNode)]),
    ]),
  ];
  return [...new Set([...reached, ...documentsNaming(database, reached.map(pathNode))])];
}
