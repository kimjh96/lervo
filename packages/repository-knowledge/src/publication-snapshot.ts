import { snapshotSourceJson } from "./scan-snapshot-ids.js";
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

/** The identity of each scan already named: a plan, a bridge, and a lint name the same one. */
const namedScans = new WeakMap<RepositoryKnowledgeScan<RepositorySourceUnitIdentity>, string>();

/**
 * The sources and units a publication is bound to, in the scan's order. Inner units are a
 * deterministic function of the bytes each whole-file unit version already binds, so only
 * whole-file units enter the identity: an observed-only source (ADR-0544) then fingerprints
 * exactly as a retained one.
 */
function publicationParts(scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>): {
  sources: { sourceId: string; path: string; json: string }[];
  units: RepositorySourceUnitIdentity[];
} {
  const sources = scan.sources
    .filter(repositorySourceCanEnterStructuralPublication)
    .map((source) => ({
      sourceId: source.sourceId,
      path: source.path,
      json: publicationSourceJson(source),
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
  const named = namedScans.get(scan);
  if (named !== undefined) return named;
  const snapshotId = publicationSnapshotId(scan);
  namedScans.set(scan, snapshotId);
  return snapshotId;
}

/** Names the publication snapshot of a scan whose maker already knows it from kept digests. */
export function nameRepositoryKnowledgePublication(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
  snapshotId: string,
): void {
  namedScans.set(scan, snapshotId);
}

function publicationSnapshotId(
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

/** A source as a publication names it, whether or not the scan kept its text. */
function publicationSourceJson(source: RepositorySource): string {
  if (source.contentRetention !== "observed_only") return snapshotSourceJson(source);
  const { contentRetention: _retention, ...observed } = source;
  return snapshotSourceJson(observed);
}
