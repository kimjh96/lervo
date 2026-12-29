import type { DocumentFreshnessKind } from "./document-freshness-kind.js";
import {
  documentFreshnessSuspicionsFor,
  type DocumentFreshnessEdgeReference,
  type DocumentFreshnessSuspicion,
} from "./document-freshness-suspicion.js";
import type { RelationDocumentExtraction } from "./relation-web-model.js";
import type { RelationWeb } from "./relation-web.js";

/** How the paths of a commit that ends a merge divide between the two sides. */
export interface DocumentFreshnessMergeSides {
  /** The staged paths that are as the other side has them. */
  readonly broughtIn: readonly string[];
  /** Every path that differs from the other side: what this side wrote, committed or staged. */
  readonly writtenHere: readonly string[];
  /** Every path that differs from what Git alone makes of the merge: what its author edited. */
  readonly editedHere: readonly string[];
}

/**
 * ADR-0716 section 3: the suspicions one commit raises at the commit gate. Its input is the staged
 * paths and the stored web; no extractor or Git command runs. A staged path that no longer exists
 * in the checkout is a deletion. Header reasons need the staged headers, which the stored web does
 * not hold, so every staged document keeps its stored declarations and the turn end handles
 * headers. A staged living document counts as updated, so it is never listed.
 *
 * In a merge, a path the other side brought in was checked against the other side's documents where
 * it was committed. Nobody checked it against a document this side wrote, so only those are asked
 * about it. A document counts as updated there only when the merge's author edited it: Git staging
 * the lines of both sides together shows it to nobody.
 */
export function documentFreshnessCommitSuspicions(input: {
  web: RelationWeb;
  stagedPaths: readonly string[];
  merge?: DocumentFreshnessMergeSides | undefined;
  exists: (path: string) => boolean;
  kindOf: (path: string) => DocumentFreshnessKind;
  summaryMinimumAreas: number;
  pointer?: (edge: DocumentFreshnessEdgeReference) => boolean;
}): DocumentFreshnessSuspicion[] {
  const staged = new Set(input.stagedPaths);
  const updated =
    input.merge === undefined
      ? staged
      : new Set(input.merge.editedHere.filter((path) => staged.has(path)));
  const suspicionsOf = (paths: readonly string[]) =>
    suspicionsOfPaths(input, paths).filter((suspicion) => !updated.has(suspicion.documentPath));
  if (input.merge === undefined) return suspicionsOf(input.stagedPaths);
  const broughtIn = new Set(input.merge.broughtIn);
  const writtenHere = new Set(input.merge.writtenHere);
  const here = ({ documentPath }: DocumentFreshnessSuspicion) => writtenHere.has(documentPath);
  return [
    ...suspicionsOf(input.stagedPaths).filter(here),
    ...suspicionsOf(input.stagedPaths.filter((path) => !broughtIn.has(path))).filter(
      (suspicion) => !here(suspicion),
    ),
  ];
}

function suspicionsOfPaths(
  input: Parameters<typeof documentFreshnessCommitSuspicions>[0],
  paths: readonly string[],
): DocumentFreshnessSuspicion[] {
  const changedPaths = paths.filter((path) => input.exists(path));
  const deletedPaths = paths.filter((path) => !input.exists(path));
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
  return suspicions;
}
