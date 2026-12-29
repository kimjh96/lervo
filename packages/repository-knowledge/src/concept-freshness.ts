// How current a stored concept is from what it cites (ADR-0544, ADR-0724). Query reads it for each
// concept that no claim's impact already judged.
import { SNAPSHOT_ID_SCHEME } from "./snapshot-groups.js";
import type { StoredBundleSnapshot, StoredConcept } from "./store-reader.js";

/** The snapshot a publication compiled now would be bound to, as each id scheme names it. */
export interface CurrentPublication {
  snapshotId: string;
  /** Hashes the whole publication, so it is asked only for a bundle that names no scheme. */
  legacySnapshotId: () => string;
}

function compiledFromCurrent(
  { snapshotId, scheme }: StoredBundleSnapshot,
  current: CurrentPublication,
): boolean {
  if (scheme === SNAPSHOT_ID_SCHEME) return snapshotId === current.snapshotId;
  return scheme === undefined && snapshotId === current.legacySnapshotId();
}

/**
 * A concept's freshness from what it cites. ADR-0544: Lervo-generated concepts cite only whole-file
 * units, which observed-only sources keep, so a missing version is a change; other concepts may
 * cite inner units that were not extracted, so a missing version is unknown while any source is
 * observed-only. ADR-0724: a generated concept that cites no unit, the index, is as current as the
 * snapshot its bundle was compiled from; any other concept without units is unknown.
 */
export function citedFreshness(
  concept: Pick<StoredConcept, "ownership" | "sourceUnitVersionIds">,
  input: {
    currentUnits: ReadonlySet<string>;
    observedOnly: boolean;
    compiledFrom: StoredBundleSnapshot | undefined;
    currentPublication: CurrentPublication;
  },
): "current" | "stale" | "unknown" {
  if (concept.sourceUnitVersionIds.length === 0) {
    if (concept.ownership !== "lervo_generated" || input.compiledFrom === undefined)
      return "unknown";
    return compiledFromCurrent(input.compiledFrom, input.currentPublication) ? "current" : "stale";
  }
  if (concept.sourceUnitVersionIds.every((id) => input.currentUnits.has(id))) return "current";
  return input.observedOnly && concept.ownership !== "lervo_generated" ? "unknown" : "stale";
}
