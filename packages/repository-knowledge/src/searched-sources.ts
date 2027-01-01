import type { ImpactScan } from "./impact.js";
import type { KeptScanIndex } from "./kept-scan-index.js";
import type { PreparedCorpus } from "./prepared-corpus.js";
import { repositoryKnowledgePublicationSnapshotId } from "./publication-snapshot.js";
import { heldScanUnits } from "./scan-unit-lookup.js";
import type {
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnitIdentity,
} from "./types.js";

/**
 * What a query's corpus is made of beside stored knowledge: the sources of a scan, and answers
 * about their units. A scan that just ran gives it, or the kept index of an earlier one (ADR-1209).
 */
export interface SearchedSources extends ImpactScan, Pick<RepositoryKnowledgeScan, "retention"> {
  generatedPathsLeftOut: readonly string[];
  /** The version of the whole-file unit of each of these sources that has one, by source id. */
  fileUnitVersions(sources: readonly RepositorySource[]): ReadonlyMap<string, string>;
  /** Of these unit versions, the ones the sources have. */
  heldVersions(versionIds: Set<string>): ReadonlySet<string>;
  /** The snapshot a publication compiled now would be bound to. */
  publicationSnapshotId(): string;
}

export function scannedSources(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
): SearchedSources {
  return {
    ...scan,
    fileUnitVersions: (sources) => {
      if (sources.length === 0) return new Map();
      const wanted = new Set(sources.map(({ sourceId }) => sourceId));
      return new Map(
        scan.units
          .filter(({ unitKind, sourceId }) => unitKind === "file" && wanted.has(sourceId))
          .map(({ sourceId, unitVersionId }) => [sourceId, unitVersionId]),
      );
    },
    heldVersions: (versionIds) =>
      heldScanUnits(scan, { versionIds, unitIds: new Set() }).versionIds,
    publicationSnapshotId: () => repositoryKnowledgePublicationSnapshotId(scan),
  };
}

/** The sources of a kept index, whose scan left these facts beside it. */
export function keptSources(
  index: KeptScanIndex,
  facts: Pick<PreparedCorpus, "coverage" | "skippedForBudget" | "retention"> &
    Pick<SearchedSources, "projectId" | "generatedPathsLeftOut">,
): SearchedSources {
  return {
    ...facts,
    snapshotId: index.snapshotId,
    sources: index.sources(),
    units: { [Symbol.iterator]: () => index.units() },
    fileUnitVersions: (sources) => index.fileUnitVersions(sources),
    heldVersions: (versionIds) => index.held({ versionIds, unitIds: new Set() }).versionIds,
    publicationSnapshotId: () => index.publicationSnapshotId(),
  };
}
