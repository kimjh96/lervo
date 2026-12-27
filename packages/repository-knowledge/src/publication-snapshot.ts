import { snapshotIdOfJson, snapshotSourceJson, unitVersionsJson } from "./scan-snapshot-ids.js";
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
 * Binds Git-carried structural knowledge without allowing repository-local
 * provider configuration to change or fingerprint canonical publications.
 * Inner units are a deterministic function of the bytes each whole-file unit
 * version already binds, so only whole-file units enter the identity: an
 * observed-only source (ADR-0544) then fingerprints exactly as a retained one.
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

function publicationSnapshotId(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
): string {
  const sources = scan.sources.filter(repositorySourceCanEnterStructuralPublication);
  const sourceIds = new Set(sources.map((source) => source.sourceId));
  return snapshotIdOfJson(
    sources.map(publicationSourceJson).join(","),
    unitVersionsJson(
      scan.units.filter((unit) => sourceIds.has(unit.sourceId) && unit.unitKind === "file"),
    ),
  );
}

/** A source as a publication names it, whether or not the scan kept its text. */
function publicationSourceJson(source: RepositorySource): string {
  if (source.contentRetention !== "observed_only") return snapshotSourceJson(source);
  const { contentRetention: _retention, ...observed } = source;
  return snapshotSourceJson(observed);
}
