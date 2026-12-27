import { pathNode, type RelationEdgeKind } from "./relation-web-model.js";
import type { RelationWebDocuments } from "./relation-web.js";

/**
 * ADR-0716 summary documents. A summary is a living document whose links reach living documents
 * in at least `documentFreshness.summaryMinimumAreas` areas, its own area included. Lervo derives
 * the set from the relation web at each revision; no one lists documents.
 *
 * One link definition serves the set and the summary rule: a strong `links_to` or `names_path`
 * edge from the document to another living Markdown document, so a document named only by a
 * backticked path counts the same in both.
 */
export interface DocumentFreshnessSummary {
  documentPath: string;
  /** Distinct areas, the document's own included. */
  areas: number;
}

const linkEdgeKinds = new Set<RelationEdgeKind>(["links_to", "names_path"]);
const markdownPattern = /\.mdx?$/iu;
const deepAreaRoots = new Set(["docs", "apps", "packages"]);

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * The first two path segments under `docs/`, `apps/`, or `packages/` (such as
 * `docs/specifications`), the first segment elsewhere, and `.` for a root file.
 */
export function documentFreshnessArea(path: string): string {
  const segments = path.split("/");
  if (segments.length === 1) return ".";
  if (deepAreaRoots.has(segments[0]!) && segments.length > 2)
    return `${segments[0]}/${segments[1]}`;
  return segments[0]!;
}

/** The living Markdown documents a document links, each with the first line that links it. */
export function documentFreshnessLinks(
  web: RelationWebDocuments,
  documentPath: string,
  living: (path: string) => boolean,
): Map<string, number> {
  const links = new Map<string, number>();
  const document = web.documents.get(documentPath);
  if (document === undefined) return links;
  const self = pathNode(documentPath);
  for (const edge of document.edges) {
    if (!linkEdgeKinds.has(edge.kind) || edge.evidence.strength !== "strong") continue;
    if (edge.from !== self || !edge.to.startsWith("path:")) continue;
    const target = edge.to.slice("path:".length);
    if (target === documentPath || !markdownPattern.test(target)) continue;
    if (!web.documents.has(target) || !living(target)) continue;
    const line = links.get(target);
    if (line === undefined || edge.evidence.line < line) links.set(target, edge.evidence.line);
  }
  return links;
}

/** The distinct areas a document's links reach, its own area included. */
export function documentFreshnessAreas(
  web: RelationWebDocuments,
  documentPath: string,
  living: (path: string) => boolean,
): number {
  const areas = new Set([documentFreshnessArea(documentPath)]);
  for (const target of documentFreshnessLinks(web, documentPath, living).keys())
    areas.add(documentFreshnessArea(target));
  return areas.size;
}

/** Every living document at or above the threshold, sorted by path. */
export function documentFreshnessSummarySet(input: {
  web: RelationWebDocuments;
  living: (path: string) => boolean;
  minimumAreas: number;
}): DocumentFreshnessSummary[] {
  const summaries: DocumentFreshnessSummary[] = [];
  for (const path of input.web.documents.keys()) {
    if (!markdownPattern.test(path) || !input.living(path)) continue;
    const areas = documentFreshnessAreas(input.web, path, input.living);
    if (areas >= input.minimumAreas) summaries.push({ documentPath: path, areas });
  }
  return summaries.sort((left, right) => compare(left.documentPath, right.documentPath));
}

/**
 * Documents that entered or left the set between two derivations (ADR-0716 section 6). A removed
 * document carries its areas after the change, such as 3 when the threshold is 4.
 */
export function documentFreshnessSummarySetChange(input: {
  before: readonly DocumentFreshnessSummary[];
  after: readonly DocumentFreshnessSummary[];
  areasAfter: (path: string) => number;
}): { added: DocumentFreshnessSummary[]; removed: DocumentFreshnessSummary[] } {
  const beforePaths = new Set(input.before.map((item) => item.documentPath));
  const afterPaths = new Set(input.after.map((item) => item.documentPath));
  return {
    added: input.after.filter((item) => !beforePaths.has(item.documentPath)),
    removed: input.before
      .filter((item) => !afterPaths.has(item.documentPath))
      .map((item) => ({
        documentPath: item.documentPath,
        areas: input.areasAfter(item.documentPath),
      })),
  };
}
