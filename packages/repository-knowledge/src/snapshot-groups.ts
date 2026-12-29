import { sha256, stableId } from "./integrity.js";

/**
 * How a snapshot id is made from what it covers. An id of scheme 1 is one hash over every source
 * and unit; `legacy-snapshot-ids.ts` still reads those.
 */
export const SNAPSHOT_ID_SCHEME = 2;
/** Every snapshot id begins with this, whatever its scheme. */
export const SNAPSHOT_ID_PREFIX = "ksnap";
/** Two hexadecimal digits name a source's group, so a snapshot has at most 256 of them. */
const GROUP_NAME = /^sha256:([a-f0-9]{2})/u;
/** Units whose source the snapshot does not hold; no path has this group. */
const UNSOURCED_GROUP = "unsourced";

/** One group's part of a snapshot, in the scan's order. */
export interface SnapshotGroup {
  /** Each source's canonical JSON. */
  sources: string[];
  unitVersionIds: string[];
}

/** The group of the source at `path`: an edit keeps the path, and so the group. */
export function snapshotGroupOf(path: string): string {
  return GROUP_NAME.exec(sha256(path))![1]!;
}

/** Sources and units by group, each group in the order they were given. */
export function snapshotGroups(
  sources: Iterable<{ sourceId: string; group: string; json: string }>,
  units: Iterable<{ sourceId: string; unitVersionId: string }>,
): Map<string, SnapshotGroup> {
  const groups = new Map<string, SnapshotGroup>();
  const groupNamed = (name: string): SnapshotGroup => {
    let group = groups.get(name);
    if (group === undefined) groups.set(name, (group = { sources: [], unitVersionIds: [] }));
    return group;
  };
  const groupOfSource = new Map<string, SnapshotGroup>();
  for (const { sourceId, group: name, json } of sources) {
    const group = groupNamed(name);
    group.sources.push(json);
    groupOfSource.set(sourceId, group);
  }
  for (const { sourceId, unitVersionId } of units)
    (groupOfSource.get(sourceId) ?? groupNamed(UNSOURCED_GROUP)).unitVersionIds.push(unitVersionId);
  return groups;
}

export function snapshotGroupDigest({ sources, unitVersionIds }: SnapshotGroup): string {
  return sha256(`{"sources":[${sources.join(",")}],"units":${JSON.stringify(unitVersionIds)}}`);
}

/** The id of the snapshot whose groups have these digests, given in any order. */
export function snapshotIdOfGroups(digests: Iterable<readonly [group: string, digest: string]>) {
  const groups = [...digests].sort(([left], [right]) => (left < right ? -1 : 1));
  return stableId(SNAPSHOT_ID_PREFIX, { scheme: SNAPSHOT_ID_SCHEME, groups });
}
