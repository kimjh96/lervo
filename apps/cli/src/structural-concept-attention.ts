// Structural concepts nearing the concept registry's bound (review of #1099): the attention report
// names each one past 75% while it is still written and read, so its document can be reworked
// before the compile holds it at the bound (ADR-0713). Nothing is the owner's to do.
import type { StructuralConceptNearBoundAttentionItemV1 } from "@lervo/application-contract";
import {
  KNOWLEDGE_CONCEPT_MAXIMUM_BYTES,
  structuralConceptsNearBound,
  type StructuralConceptNearBound,
} from "@lervo/repository-knowledge";

/** The concepts past the warning bound; null when the registry could not be listed. */
export async function readStructuralConceptsNearBound(
  repositoryRoot: string,
): Promise<StructuralConceptNearBound[] | null> {
  return structuralConceptsNearBound(repositoryRoot).catch(() => null);
}

export function structuralConceptAttentionItems(
  concepts: readonly StructuralConceptNearBound[] | null | undefined,
): StructuralConceptNearBoundAttentionItemV1[] {
  return (concepts ?? []).map(({ conceptId, documentPath, bytes }) => {
    const share = Math.round((bytes / KNOWLEDGE_CONCEPT_MAXIMUM_BYTES) * 100);
    const of = documentPath === null ? "" : ` of ${documentPath}`;
    return {
      schemaVersion: 1,
      kind: "structural_concept_near_bound",
      itemId: `structural_concept_near_bound_${conceptId}`,
      state: "observed",
      conceptId,
      documentPath,
      bytes,
      boundBytes: KNOWLEDGE_CONCEPT_MAXIMUM_BYTES,
      actionOwner: "unassigned",
      requiresUserAction: false,
      blocking: false,
      instruction: `The structural concept ${conceptId}${of} is ${bytes} bytes, ${share}% of the ${KNOWLEDGE_CONCEPT_MAXIMUM_BYTES}-byte concept registry bound. It is still written and read; past the bound Lervo holds it alone, keeps its last generated file, and compiles everything else. Rework the document, or what its concept lists, before then. Nothing needs doing now.`,
    };
  });
}
