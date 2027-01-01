import { citedFreshness } from "./concept-freshness.js";
import type { KeptScanIndex, ScanSourceChanges } from "./kept-scan-index.js";
import {
  loadStoredBundleSnapshots,
  type StoredBundleSnapshot,
  type StoredConcept,
} from "./store-reader.js";
import type { KnowledgeFreshness } from "./types.js";

/** The unit versions that left the scan with these changes, and those that joined it. */
export interface MovedVersions {
  left: ReadonlySet<string>;
  joined: ReadonlySet<string>;
}

export function movedVersions(
  index: KeptScanIndex,
  { placed, gone }: ScanSourceChanges,
): MovedVersions {
  const earlier = index.versionsOf([...placed.map(({ source }) => source.path), ...gone]);
  const current = new Set(placed.flatMap(({ units }) => units.map((unit) => unit.unitVersionId)));
  return {
    left: new Set([...earlier].filter((id) => !current.has(id))),
    joined: new Set([...current].filter((id) => !earlier.has(id))),
  };
}

/**
 * How fresh each concept is now, where `stored` is what it was before the changes, or null when it
 * was not judged. A concept that was current held all it cites, so only one that was not, and cites
 * a version that joined, needs the whole index asked again.
 */
export async function patchedFreshness(input: {
  root: string;
  entries: readonly { concept: StoredConcept; stored: KnowledgeFreshness | null }[];
  /** What impact analysis judged now; it judges the same concepts it judged before the changes. */
  judged: ReadonlyMap<string, KnowledgeFreshness>;
  moved: MovedVersions;
  next: KeptScanIndex;
}): Promise<(concept: StoredConcept, stored: KnowledgeFreshness | null) => KnowledgeFreshness> {
  const { entries, judged, moved, next } = input;
  const cites = (concept: StoredConcept, versions: ReadonlySet<string>) =>
    concept.sourceUnitVersionIds.some((id) => versions.has(id));
  const askedAgain = (concept: StoredConcept, stored: KnowledgeFreshness | null) =>
    stored === null || (stored !== "current" && cites(concept, moved.joined));
  const { versionIds: restored } = next.held({
    versionIds: new Set(
      entries
        .filter(({ concept, stored }) => askedAgain(concept, stored))
        .flatMap(({ concept }) => concept.sourceUnitVersionIds),
    ),
    unitIds: new Set(),
  });
  // Only a generated index cites no unit; it is as current as the publication it was compiled from.
  const compared = entries.some(({ concept }) => comparedWithPublication(concept));
  const bundles = compared
    ? await loadStoredBundleSnapshots(input.root)
    : new Map<string, StoredBundleSnapshot>();
  const currentPublication = next.publicationSnapshotId();
  const cited = (concept: StoredConcept, currentUnits: ReadonlySet<string>) =>
    citedFreshness(concept, {
      currentUnits,
      observedOnly: false,
      compiledFrom: bundles.get(concept.path),
      currentPublication,
    });
  return (concept, stored) => {
    const judgment = judged.get(concept.conceptId);
    if (judgment !== undefined) return judgment;
    if (comparedWithPublication(concept) || askedAgain(concept, stored))
      return cited(concept, restored);
    if (stored === null || stored !== "current" || !cites(concept, moved.left)) return stored!;
    return cited(
      concept,
      new Set(concept.sourceUnitVersionIds.filter((id) => !moved.left.has(id))),
    );
  };
}

function comparedWithPublication(concept: StoredConcept): boolean {
  return concept.sourceUnitVersionIds.length === 0 && concept.ownership === "lervo_generated";
}
