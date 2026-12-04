// What a repository layout plan holds for registry files it cannot read safely (owner rule
// rule_71ba2fb3): each held concept names itself and holds only its own document's moves.
import { heldConceptOfDocument, type HeldConceptRegistryItem } from "./concept-registry-holds.js";
import type { RepositoryLayoutCandidates } from "./repository-layout-candidates.js";
import type { RepositoryLayoutHeldRegistryItem } from "./repository-layout-plan.js";
import type { HeldStructuralConcept } from "./types.js";

/** A held concept as the plan names it: it holds its document's moves and its digest part. */
export function heldConceptPlanItem(
  item: HeldConceptRegistryItem,
): RepositoryLayoutHeldRegistryItem {
  return {
    registry: "concepts",
    path: item.file,
    reason: item.reason,
    holds: "concept",
    ...(item.documentPath === null ? {} : { documentPath: item.documentPath }),
  };
}

/** A concept the recompile would write past the bound, as the plan names it: only it waits. */
export function heldConceptOutputPlanItem(
  concept: HeldStructuralConcept,
): RepositoryLayoutHeldRegistryItem {
  return {
    registry: "concepts",
    path: concept.path,
    reason: concept.reason,
    holds: "concept_output",
    documentPath: concept.documentPath,
  };
}

/** The candidate source paths whose concept file is held; only their moves wait. */
export function repositoryLayoutHeldSources(
  held: ReadonlyArray<HeldConceptRegistryItem>,
  classified: Pick<RepositoryLayoutCandidates, "candidates">,
  projectId: string,
): Set<string> {
  return new Set(
    classified.candidates
      .filter(
        ({ source }) =>
          heldConceptOfDocument(held, {
            projectId,
            sourceId: source.sourceId,
            path: source.path,
          }) !== undefined,
      )
      .map(({ source }) => source.path),
  );
}
