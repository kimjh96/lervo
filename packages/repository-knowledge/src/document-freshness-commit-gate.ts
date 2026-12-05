import type { DocumentFreshnessKind } from "./document-freshness-kind.js";
import {
  documentFreshnessSuspicionsFor,
  type DocumentFreshnessEdgeReference,
  type DocumentFreshnessSuspicion,
} from "./document-freshness-suspicion.js";
import type { RelationDocumentExtraction } from "./relation-web-model.js";
import type { RelationWeb } from "./relation-web.js";

/**
 * ADR-0716 section 3: the suspicions one commit raises at the commit gate. Its input is the staged
 * paths and the stored web; no extractor or Git command runs. A staged path that no longer exists
 * in the checkout is a deletion. Header reasons need the staged headers, which the stored web does
 * not hold, so every staged document keeps its stored declarations and the turn end handles
 * headers. A staged living document counts as updated, so it is never listed.
 */
export function documentFreshnessCommitSuspicions(input: {
  web: RelationWeb;
  stagedPaths: readonly string[];
  exists: (path: string) => boolean;
  kindOf: (path: string) => DocumentFreshnessKind;
  summaryMinimumAreas: number;
  pointer?: (edge: DocumentFreshnessEdgeReference) => boolean;
}): DocumentFreshnessSuspicion[] {
  const staged = new Set(input.stagedPaths);
  const changedPaths = input.stagedPaths.filter((path) => input.exists(path));
  const deletedPaths = input.stagedPaths.filter((path) => !input.exists(path));
  const previousExtractions = new Map<string, RelationDocumentExtraction>();
  for (const path of changedPaths) {
    const stored = input.web.documents.get(path);
    if (stored !== undefined) previousExtractions.set(path, stored);
  }
  const { suspicions } = documentFreshnessSuspicionsFor({
    web: input.web,
    change: { changedPaths, deletedPaths, previousExtractions },
    kindOf: input.kindOf,
    summaryMinimumAreas: input.summaryMinimumAreas,
    ...(input.pointer === undefined ? {} : { pointer: input.pointer }),
  });
  return suspicions.filter((suspicion) => !staged.has(suspicion.documentPath));
}
