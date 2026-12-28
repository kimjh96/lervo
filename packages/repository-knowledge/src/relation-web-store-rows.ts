import type { DatabaseSync } from "node:sqlite";

import type {
  RelationDocument,
  RelationEdge,
  RelationEdgeKind,
  RelationEdgeStrength,
  RelationLineageKind,
  RelationLineageRecord,
  RelationWorkspacePackage,
} from "./relation-web-model.js";

export type Row = Record<string, unknown>;

/** The highest character a path below a directory can start with, for a primary-key range. */
export const PATH_RANGE_END = "\u{10FFFF}";

export function text(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== "string") throw new Error(`relation web column ${key} is not text`);
  return value;
}

export function optionalText(row: Row, key: string): string | null {
  return row[key] === null ? null : text(row, key);
}

export function integer(row: Row, key: string): number {
  const value = Number(row[key]);
  if (!Number.isSafeInteger(value)) throw new Error(`relation web column ${key} is not integer`);
  return value;
}

/** Every row of `sql`. A list parameter is bound as JSON and read with `json_each`. */
export function rows(
  database: DatabaseSync,
  sql: string,
  ...lists: readonly (readonly string[])[]
): Row[] {
  return database.prepare(sql).all(...lists.map((list) => JSON.stringify(list))) as Row[];
}

export function relationEdgeOf(row: Row): RelationEdge {
  const part = optionalText(row, "part");
  return {
    kind: text(row, "kind") as RelationEdgeKind,
    from: text(row, "from_node"),
    to: text(row, "to_node"),
    evidence: {
      extractorVersion: integer(row, "extractor_version"),
      sourceDocument: text(row, "source_document"),
      line: integer(row, "line"),
      strength: text(row, "strength") as RelationEdgeStrength,
      observedRevision: optionalText(row, "observed_revision"),
    },
    ...(part === null ? {} : { part }),
  };
}

/** The documents of `documentRows`, each with its edges in the order of `edgeRows`. */
export function relationDocumentsOf(
  documentRows: readonly Row[],
  edgeRows: readonly Row[],
): RelationDocument[] {
  const edges = new Map<string, RelationEdge[]>();
  for (const row of edgeRows) {
    const edge = relationEdgeOf(row);
    const known = edges.get(edge.evidence.sourceDocument);
    if (known === undefined) edges.set(edge.evidence.sourceDocument, [edge]);
    else known.push(edge);
  }
  return documentRows.map((row) => ({
    path: text(row, "path"),
    contentHash: text(row, "content_hash"),
    extractorVersion: integer(row, "extractor_version"),
    observedRevision: optionalText(row, "observed_revision"),
    adr: optionalText(row, "adr"),
    status: optionalText(row, "status"),
    truncated: integer(row, "truncated") === 1,
    role: text(row, "role"),
    historical: integer(row, "historical") === 1,
    edges: edges.get(text(row, "path")) ?? [],
  }));
}

export function relationPackageOf(row: Row): RelationWorkspacePackage {
  return { name: text(row, "name"), directory: text(row, "directory") };
}

export function relationLineageOf(row: Row): RelationLineageRecord {
  const to = optionalText(row, "to_path");
  return {
    kind: text(row, "kind") as RelationLineageKind,
    from: text(row, "from_path"),
    record: text(row, "record"),
    ...(to === null ? {} : { to }),
  };
}
