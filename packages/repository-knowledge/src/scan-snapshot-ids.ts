import { canonicalJson } from "./integrity.js";
import {
  snapshotGroupDigest,
  snapshotGroupOf,
  snapshotGroups,
  snapshotIdOfGroups,
} from "./snapshot-groups.js";
import type { RepositoryKnowledgeScan, RepositorySource, RepositorySourceUnit } from "./types.js";

/**
 * The identity of each source already written, for as long as the source itself is held. A scan's
 * sources are never changed in place, and one inspection names the same ones many times.
 */
const writtenSources = new WeakMap<RepositorySource, string>();

/**
 * One source as the snapshot identities name it: canonical JSON of every field but its text. A
 * deferred source names the same bytes as a held one (ADR-0831), so the mark is left out too.
 */
export function snapshotSourceJson(source: RepositorySource): string {
  const written = writtenSources.get(source);
  if (written !== undefined) return written;
  const json = sourceJson(source);
  writtenSources.set(source, json);
  return json;
}

function sourceJson(source: RepositorySource): string {
  const { content: _content, ...held } = source;
  if (held.contentRetention !== "deferred") return canonicalJson(held);
  const { contentRetention: _deferred, ...unmarked } = held;
  return canonicalJson(unmarked);
}

/**
 * The two identities of a scan over its sources and units. `snapshotId` covers everything the scan
 * holds; `contentSnapshotId` leaves out the revision and the host's evidence.
 */
export function scanSnapshotIds(scan: {
  sources: readonly RepositorySource[];
  units: ReadonlyArray<Pick<RepositorySourceUnit, "unitKind" | "unitVersionId" | "sourceId">>;
}): Pick<RepositoryKnowledgeScan, "snapshotId" | "contentSnapshotId"> {
  const sources = scan.sources.map((source) => ({
    kind: source.kind,
    sourceId: source.sourceId,
    group: snapshotGroupOf(source.path),
    json: snapshotSourceJson(source),
  }));
  const groups = snapshotGroups(sources, scan.units);
  const contentGroups = snapshotGroups(
    sources.filter(
      ({ kind }) =>
        kind !== "revision_metadata" &&
        kind !== "verification_result" &&
        kind !== "execution_event",
    ),
    scan.units.filter(
      ({ unitKind }) =>
        unitKind !== "revision" && unitKind !== "verification" && unitKind !== "event",
    ),
  );
  const digests = new Map(
    [...groups].map(([name, group]) => [name, snapshotGroupDigest(group)] as const),
  );
  const contentDigests = [...contentGroups].map(([name, content]) => {
    const whole = groups.get(name);
    // A group that nothing was left out of is the same group.
    const same =
      whole?.sources.length === content.sources.length &&
      whole.unitVersionIds.length === content.unitVersionIds.length;
    return [name, same ? digests.get(name)! : snapshotGroupDigest(content)] as const;
  });
  return {
    snapshotId: snapshotIdOfGroups(digests),
    contentSnapshotId: snapshotIdOfGroups(contentDigests),
  };
}
