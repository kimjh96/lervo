import { stableIdOfJson } from "./integrity.js";
import { publicationParts } from "./publication-snapshot.js";
import { snapshotSourceJson } from "./scan-snapshot-ids.js";
import { SNAPSHOT_ID_PREFIX } from "./snapshot-groups.js";
import type { RepositoryKnowledgeScan, RepositorySourceUnitIdentity } from "./types.js";

type IdentityScan = RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;

/**
 * An id of scheme 1: one hash over every source and unit version in the scan's order. Nothing
 * writes these ids any more. They are read because bundles, generation manifests, and candidates
 * stored before scheme 2 name their snapshot with one.
 */
export function legacySnapshotIdOfParts(
  sources: readonly string[],
  unitVersionIds: readonly string[],
): string {
  return stableIdOfJson(SNAPSHOT_ID_PREFIX, [
    `{"sources":[${sources.join(",")}],"units":${JSON.stringify(unitVersionIds)}}`,
  ]);
}

/** Whether a stored snapshot id, of either scheme, names this scan. */
export function namesScan(storedSnapshotId: string, scan: IdentityScan): boolean {
  return (
    storedSnapshotId === scan.snapshotId ||
    storedSnapshotId ===
      legacySnapshotIdOfParts(
        scan.sources.map(snapshotSourceJson),
        scan.units.map(({ unitVersionId }) => unitVersionId),
      )
  );
}

/** The scheme 1 id of what `repositoryKnowledgePublicationSnapshotId` names. */
export function legacyPublicationSnapshotId(scan: IdentityScan): string {
  const { sources, units } = publicationParts(scan);
  return legacySnapshotIdOfParts(
    sources.map(({ json }) => json),
    units.map(({ unitVersionId }) => unitVersionId),
  );
}
