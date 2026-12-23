import { isConceptDocument } from "./document-concepts.js";
import { repositorySourceKindForPath } from "./repository-source-classification.js";
import { observedOnlySource } from "./scan-retention.js";
import type {
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnitIdentity,
  UnsearchedDocuments,
  UnsearchedDocumentReason,
} from "./types.js";

/** How many of a reason's documents are named; its count always covers all of them. */
const NAMED_DOCUMENTS = 5;

/** The scan's reasons that leave a document's text out, though its owner keeps it as a document. */
const SCAN_REASONS: ReadonlySet<string> = new Set<UnsearchedDocumentReason>([
  "file_size_limit",
  "binary_content",
  "invalid_utf8",
]);

function scanReason(source: RepositorySource): UnsearchedDocumentReason | undefined {
  if (source.status === "included") return observedOnlySource(source) ? "scan_budget" : undefined;
  return source.reason !== undefined && SCAN_REASONS.has(source.reason)
    ? (source.reason as UnsearchedDocumentReason)
    : undefined;
}

/**
 * The current documents the scan left without searchable text, by reason (ADR-0906). A link is searched at the
 * path it leads to, and policy exclusions and secret candidates are left out on purpose, so none
 * of them is a gap.
 */
export function unsearchedDocuments(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
  unreadable: ReadonlySet<string>,
): UnsearchedDocuments[] {
  const paths = new Map<UnsearchedDocumentReason, string[]>();
  for (const source of scan.sources) {
    // The scan reclassifies bytes that are not text; the path still says it is a document.
    if (!isConceptDocument({ ...source, kind: repositorySourceKindForPath(source.path) })) continue;
    const reason = unreadable.has(source.path) ? "unreadable" : scanReason(source);
    if (reason === undefined) continue;
    const known = paths.get(reason);
    if (known === undefined) paths.set(reason, [source.path]);
    else known.push(source.path);
  }
  return [...paths].map(([reason, found]) => reported(reason, found)).sort(byReason);
}

/** The scan's unsearched documents together with those the search corpus had no room for. */
export function withDocumentsLeftOut(
  unsearched: UnsearchedDocuments[],
  leftOut: readonly string[],
): UnsearchedDocuments[] {
  if (leftOut.length === 0) return unsearched;
  return [...unsearched, reported("search_corpus_limit", leftOut)].sort(byReason);
}

function byReason(left: UnsearchedDocuments, right: UnsearchedDocuments): number {
  return left.reason < right.reason ? -1 : 1;
}

function reported(reason: UnsearchedDocumentReason, paths: readonly string[]): UnsearchedDocuments {
  return { reason, count: paths.length, paths: [...paths].sort().slice(0, NAMED_DOCUMENTS) };
}
