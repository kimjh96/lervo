import { stableId } from "./integrity.js";
import type { RepositoryKnowledgeScan, RepositorySource, RepositorySourceUnit } from "./types.js";

/**
 * The two identities of a scan over its sources and units. `snapshotId` covers everything the scan
 * holds; `contentSnapshotId` leaves out the revision and the host's evidence.
 */
export function scanSnapshotIds(scan: {
  sources: readonly RepositorySource[];
  units: ReadonlyArray<Pick<RepositorySourceUnit, "unitKind" | "unitVersionId">>;
}): Pick<RepositoryKnowledgeScan, "snapshotId" | "contentSnapshotId"> {
  // A deferred source names the same bytes as a held one (ADR-0831), so identities ignore the mark.
  const snapshotMaterials = scan.sources.map(({ content: _content, ...source }) => {
    if (source.contentRetention !== "deferred") return source;
    const { contentRetention: _deferred, ...held } = source;
    return held;
  });
  const contentSnapshotMaterials = snapshotMaterials.filter(
    (source) =>
      source.kind !== "revision_metadata" &&
      source.kind !== "verification_result" &&
      source.kind !== "execution_event",
  );
  const contentUnitVersions = scan.units
    .filter(
      (unit) =>
        unit.unitKind !== "revision" &&
        unit.unitKind !== "verification" &&
        unit.unitKind !== "event",
    )
    .map((unit) => unit.unitVersionId);
  return {
    snapshotId: stableId("ksnap", {
      sources: snapshotMaterials,
      units: scan.units.map((unit) => unit.unitVersionId),
    }),
    contentSnapshotId: stableId("ksnap", {
      sources: contentSnapshotMaterials,
      units: contentUnitVersions,
    }),
  };
}
