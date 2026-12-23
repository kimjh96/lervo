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
 * The current documents a query could not search, by reason (ADR-0902). A link is searched at the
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
  return [...paths]
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([reason, found]) => ({
      reason,
      count: found.length,
      paths: found.sort().slice(0, NAMED_DOCUMENTS),
    }));
}
