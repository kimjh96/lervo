import { canonicalJson, stableIdOfJson } from "./integrity.js";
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
 * The snapshot id over sources and unit versions, each given as the elements of a canonical JSON
 * array without its brackets: what `stableId("ksnap", { sources, units })` gives the parsed lists.
 */
export function snapshotIdOfJson(
  sources: string | Uint8Array,
  unitVersions: string | Uint8Array,
): string {
  return stableIdOfJson("ksnap", ['{"sources":[', sources, '],"units":[', unitVersions, "]}"]);
}

/** The unit versions as the elements of a JSON array, in the order given. */
export function unitVersionsJson(
  units: ReadonlyArray<Pick<RepositorySourceUnit, "unitVersionId">>,
): string {
  return JSON.stringify(units.map((unit) => unit.unitVersionId)).slice(1, -1);
}

/**
 * The two identities of a scan over its sources and units. `snapshotId` covers everything the scan
 * holds; `contentSnapshotId` leaves out the revision and the host's evidence.
 */
export function scanSnapshotIds(scan: {
  sources: readonly RepositorySource[];
  units: ReadonlyArray<Pick<RepositorySourceUnit, "unitKind" | "unitVersionId">>;
}): Pick<RepositoryKnowledgeScan, "snapshotId" | "contentSnapshotId"> {
  const sources = scan.sources.map((source) => ({ source, json: snapshotSourceJson(source) }));
  const contentSources = sources.filter(
    ({ source }) =>
      source.kind !== "revision_metadata" &&
      source.kind !== "verification_result" &&
      source.kind !== "execution_event",
  );
  const contentUnits = scan.units.filter(
    (unit) =>
      unit.unitKind !== "revision" && unit.unitKind !== "verification" && unit.unitKind !== "event",
  );
  return {
    snapshotId: snapshotIdOfJson(
      sources.map(({ json }) => json).join(","),
      unitVersionsJson(scan.units),
    ),
    contentSnapshotId: snapshotIdOfJson(
      contentSources.map(({ json }) => json).join(","),
      unitVersionsJson(contentUnits),
    ),
  };
}
