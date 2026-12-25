// Whether a stored concept's publication is there, and what its absence means.
import { lstat } from "node:fs/promises";

import { safePublicationPath } from "./repository-publication-files.js";
import type { StoredConcept } from "./store-reader.js";
import type { KnowledgeLintIssue } from "./types.js";

/** A concept names a publication that is not a regular file. */
export const CONCEPT_PUBLICATION_MISSING = "publication_missing";

/**
 * A user-owned concept publishes the document it was compiled from. When no generation materializes
 * the current snapshot and none of the concept's units is in it, that document was deleted after the
 * concept was compiled: the concept waits for the next refresh, and no publication was lost. A
 * current generation compiled only documents that exist, so there the absence is a loss.
 */
function awaitsRefresh(
  concept: Pick<StoredConcept, "ownership" | "sourceUnitVersionIds">,
  snapshot: { currentUnits: ReadonlySet<string>; materialized: boolean },
): boolean {
  return (
    !snapshot.materialized &&
    concept.ownership === "user" &&
    concept.sourceUnitVersionIds.length > 0 &&
    !concept.sourceUnitVersionIds.some((id) => snapshot.currentUnits.has(id))
  );
}

export async function lintConceptPublication(input: {
  root: string;
  /** The sidecar the concept is stored in. */
  file: string;
  concept: Pick<StoredConcept, "ownership" | "path" | "sourceUnitVersionIds">;
  /** The scan's units, and whether a generation materializes that scan. */
  snapshot: { currentUnits: ReadonlySet<string>; materialized: boolean };
}): Promise<KnowledgeLintIssue | null> {
  const { concept } = input;
  const publication = safePublicationPath(input.root, concept.path);
  if (publication === null)
    return {
      code: "publication_outside_repository",
      severity: "error",
      path: input.file,
      message: `${concept.path} escapes the repository.`,
    };
  try {
    const stats = await lstat(publication);
    if (stats.isFile() && !stats.isSymbolicLink()) return null;
  } catch {
    // An unreadable path is reported below like an absent one.
  }
  return awaitsRefresh(concept, input.snapshot)
    ? {
        code: CONCEPT_PUBLICATION_MISSING,
        severity: "warning",
        path: concept.path,
        message:
          "The document was deleted after its concept was compiled. The next knowledge refresh drops the concept.",
      }
    : {
        code: CONCEPT_PUBLICATION_MISSING,
        severity: "error",
        path: concept.path,
        message: "The concept publication does not exist as a regular file.",
      };
}
