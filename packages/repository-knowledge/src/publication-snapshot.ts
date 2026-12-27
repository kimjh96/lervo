import { canonicalJson } from "./integrity.js";
import {
  snapshotGroupDigest,
  snapshotGroupOf,
  snapshotGroups,
  snapshotIdOfGroups,
} from "./snapshot-groups.js";
import type {
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnitIdentity,
} from "./types.js";

export function repositorySourceCanEnterStructuralPublication(source: RepositorySource): boolean {
  return (
    source.agentArtifact?.contentHandling !== "local_inventory_only" &&
    source.kind !== "revision_metadata" &&
    source.kind !== "verification_result" &&
    source.kind !== "execution_event"
  );
}

/**
 * The sources and units a publication is bound to, in the scan's order. Inner units are a
 * deterministic function of the bytes each whole-file unit version already binds, so only
 * whole-file units enter the identity: an observed-only source (ADR-0544) then fingerprints
 * exactly as a retained one.
 */
export function publicationParts(scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>): {
  sources: { sourceId: string; path: string; json: string }[];
  units: RepositorySourceUnitIdentity[];
} {
  const sources = scan.sources
    .filter(repositorySourceCanEnterStructuralPublication)
    .map(({ content: _content, contentRetention: _retention, ...source }) => ({
      sourceId: source.sourceId,
      path: source.path,
      json: canonicalJson(source),
    }));
  const sourceIds = new Set(sources.map(({ sourceId }) => sourceId));
  return {
    sources,
    units: scan.units.filter((unit) => unit.unitKind === "file" && sourceIds.has(unit.sourceId)),
  };
}

/**
 * Binds Git-carried structural knowledge without allowing repository-local
 * provider configuration to change or fingerprint canonical publications.
 */
export function repositoryKnowledgePublicationSnapshotId(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
): string {
  const { sources, units } = publicationParts(scan);
  const groups = snapshotGroups(
    sources.map((source) => ({ ...source, group: snapshotGroupOf(source.path) })),
    units,
  );
  return snapshotIdOfGroups(
    [...groups].map(([name, group]) => [name, snapshotGroupDigest(group)] as const),
  );
}
