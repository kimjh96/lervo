import type { DatabaseSync } from "node:sqlite";

import type { ConnectionDocuments, ConnectionEdge } from "./document-freshness-connection.js";
import type { RelationEdgeKind, RelationEdgeStrength } from "./relation-web-model.js";
import { integer, rows, text, type Row } from "./relation-web-store-rows.js";

/**
 * The documents of the stored web. The edges of one document are read when they are asked for, so
 * a question about the living documents does not load those of every record.
 */
export function storedConnectionDocuments(database: DatabaseSync): ConnectionDocuments {
  const edges = database.prepare(
    "SELECT kind, from_node, to_node, strength FROM edges WHERE source_document = ?",
  );
  return {
    documents: rows(database, "SELECT path, historical FROM documents").map((row) => ({
      path: text(row, "path"),
      historical: integer(row, "historical") === 1,
    })),
    edgesOf: (path) =>
      (edges.all(path) as Row[]).map((row): ConnectionEdge => ({
        kind: text(row, "kind") as RelationEdgeKind,
        from: text(row, "from_node"),
        to: text(row, "to_node"),
        strength: text(row, "strength") as RelationEdgeStrength,
      })),
  };
}
