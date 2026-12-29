import {
  pathNode,
  type RelationEdgeKind,
  type RelationEdgeStrength,
} from "./relation-web-model.js";
import type { RelationWeb } from "./relation-web.js";

/** What of an edge says whether a code change reaches the document it comes from. */
export interface ConnectionEdge {
  kind: RelationEdgeKind;
  from: string;
  to: string;
  strength: RelationEdgeStrength;
}

/** The documents of a relation web, whether it is in memory or in its store. */
export interface ConnectionDocuments {
  documents: Iterable<{ path: string; historical: boolean }>;
  /** The edges a document's text declares; asked only of the documents that are judged. */
  edgesOf: (documentPath: string) => readonly ConnectionEdge[];
}

const codeEdgeKinds = new Set<RelationEdgeKind>(["links_to", "names_path"]);
const nameEdgeKinds = new Set<RelationEdgeKind>(["names_package", "names_command"]);
const markdownPattern = /\.mdx?$/iu;

/**
 * ADR-0716: true when a code change can reach the document directly, through a strong edge to a
 * non-Markdown path, a package, or a command. Other living documents are reached only by header
 * reasons, the summary rule, and link lint.
 */
function connects(documentPath: string, edge: ConnectionEdge): boolean {
  if (edge.from !== pathNode(documentPath) || edge.strength !== "strong") return false;
  if (nameEdgeKinds.has(edge.kind)) return true;
  return (
    codeEdgeKinds.has(edge.kind) &&
    edge.to.startsWith("path:") &&
    !markdownPattern.test(edge.to.slice("path:".length))
  );
}

/** The documents of a web that is held in memory. */
export function connectionDocumentsOfWeb(web: RelationWeb): ConnectionDocuments {
  return {
    documents: web.documents.values(),
    edgesOf: (path) =>
      (web.documents.get(path)?.edges ?? []).map(({ kind, from, to, evidence }) => ({
        kind,
        from,
        to,
        strength: evidence.strength,
      })),
  };
}

/** The living Markdown documents no code change reaches directly, sorted by path. */
export function documentFreshnessUnconnected(
  { documents, edgesOf }: ConnectionDocuments,
  living: (document: { path: string; historical: boolean }) => boolean,
): string[] {
  const unconnected: string[] = [];
  for (const document of documents) {
    const { path } = document;
    if (!markdownPattern.test(path) || !living(document)) continue;
    if (!edgesOf(path).some((edge) => connects(path, edge))) unconnected.push(path);
  }
  return unconnected.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}
