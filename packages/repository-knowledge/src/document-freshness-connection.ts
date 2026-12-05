import { pathNode, type RelationEdgeKind } from "./relation-web-model.js";
import type { RelationWeb } from "./relation-web.js";

const codeEdgeKinds = new Set<RelationEdgeKind>(["links_to", "names_path"]);
const nameEdgeKinds = new Set<RelationEdgeKind>(["names_package", "names_command"]);
const markdownPattern = /\.mdx?$/iu;

/**
 * ADR-0716: true when a code change can reach the document directly, through a strong edge to a
 * non-Markdown path, a package, or a command. Other living documents are reached only by header
 * reasons, the summary rule, and link lint.
 */
export function documentFreshnessConnected(web: RelationWeb, documentPath: string): boolean {
  const document = web.documents.get(documentPath);
  if (document === undefined) return false;
  const self = pathNode(documentPath);
  return document.edges.some((edge) => {
    if (edge.from !== self || edge.evidence.strength !== "strong") return false;
    if (nameEdgeKinds.has(edge.kind)) return true;
    return (
      codeEdgeKinds.has(edge.kind) &&
      edge.to.startsWith("path:") &&
      !markdownPattern.test(edge.to.slice("path:".length))
    );
  });
}

/** The living Markdown documents no code change reaches directly, sorted by path. */
export function documentFreshnessUnconnected(
  web: RelationWeb,
  living: (path: string) => boolean,
): string[] {
  return [...web.documents.keys()]
    .filter(
      (path) =>
        markdownPattern.test(path) && living(path) && !documentFreshnessConnected(web, path),
    )
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}
