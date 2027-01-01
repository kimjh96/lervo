import {
  addHeldIds,
  askedIds,
  keptGroupSources,
  keptGroupUnits,
  keptScanGroup,
  keptUnit,
  type KeptScanGroup,
  type KeptUnit,
} from "./kept-scan-group.js";
import { inOneOrder } from "@lervo/name-order-contract";
import { observedOnlySource } from "./scan-retention.js";
import type { CitedUnits } from "./scan-unit-lookup.js";
import { snapshotGroupOf, snapshotIdOfGroups } from "./snapshot-groups.js";
import type {
  KeyedPreparationProjection,
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnitIdentity,
} from "./types.js";

const KEPT_SCAN_INDEX_SCHEMA_VERSION = 3;
const KEY_SEPARATOR = "\0";

/** A source as the scan holds it now, with the units of its bytes. */
export interface ReplacedScanSource {
  source: RepositorySource;
  units: readonly RepositorySourceUnitIdentity[];
}

/** The sources that came to a scan or were read again, and the paths of those it no longer has. */
export interface ScanSourceChanges {
  placed: readonly ReplacedScanSource[];
  gone: readonly string[];
}

interface ScanGroup {
  sources: RepositorySource[];
  units: RepositorySourceUnitIdentity[];
}

type UnitRow = Pick<RepositorySourceUnitIdentity, "unitId" | "unitVersionId">;

/**
 * The identities of a kept scan, in the groups its snapshot id is made of, so that a query or an
 * inspection after an edit makes the new ones from the edited sources' groups instead of scanning
 * the repository again (ADR-0990).
 */
export class KeptScanIndex {
  readonly snapshotId: string;

  private constructor(private readonly groups: ReadonlyMap<string, KeptScanGroup>) {
    this.snapshotId = snapshotIdOfGroups(
      [...groups].map(([name, { digest }]) => [name, digest] as const),
    );
  }

  /**
   * The index of a scan, or null for one whose edit a full scan has to judge: text released for
   * the budget changes what every other source may keep.
   */
  static of(scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>): KeptScanIndex | null {
    if (scan.sources.some(observedOnlySource)) return null;
    const parts = new Map<string, ScanGroup>();
    const partOfSource = new Map<string, ScanGroup>();
    for (const source of scan.sources) {
      const name = snapshotGroupOf(source.path);
      let part = parts.get(name);
      if (part === undefined) parts.set(name, (part = { sources: [], units: [] }));
      partOfSource.set(source.sourceId, part);
      part.sources.push(source);
    }
    for (const unit of scan.units) {
      const part = partOfSource.get(unit.sourceId);
      if (part === undefined) return null;
      part.units.push(unit);
    }
    const groups = new Map<string, KeptScanGroup>();
    for (const [name, { sources, units }] of parts) {
      // One group's unit rows are let go before the next group's are made.
      const positions = new Map(sources.map(({ sourceId }, position) => [sourceId, position]));
      const rows = units.map((unit) => keptUnit(unit, positions.get(unit.sourceId)!));
      const group = keptScanGroup(sources, rows);
      if (group === null) return null;
      groups.set(name, group);
    }
    return new KeptScanIndex(groups);
  }

  /**
   * The stored index of the scan `snapshotId` names, or null when it is not that one. A group that
   * could not be read back is missing here, and the id then differs.
   */
  static restored(
    loaded: KeyedPreparationProjection | null,
    snapshotId: string,
  ): KeptScanIndex | null {
    const header = loaded?.header as { schemaVersion?: number } | null | undefined;
    if (header?.schemaVersion !== KEPT_SCAN_INDEX_SCHEMA_VERSION) return null;
    const index = new KeptScanIndex(
      new Map(
        loaded!.entries.map(([key, group]) => [
          key.split(KEY_SEPARATOR, 1)[0]!,
          group as KeptScanGroup,
        ]),
      ),
    );
    return index.snapshotId === snapshotId ? index : null;
  }

  /** One entry per group under a header that never moves, so a write stores only moved groups. */
  projection(): KeyedPreparationProjection {
    return {
      header: { schemaVersion: KEPT_SCAN_INDEX_SCHEMA_VERSION },
      entries: [...this.groups].map(([name, group]) => [
        [name, group.digest, group.publicationDigest ?? ""].join(KEY_SEPARATOR),
        group,
      ]),
    };
  }

  get textBytes(): number {
    let total = 0;
    for (const { textBytes } of this.groups.values()) total += textBytes;
    return total;
  }

  /** The source at `path` as the scan's identity names it, without its text. */
  source(path: string): RepositorySource | null {
    const group = this.groups.get(snapshotGroupOf(path));
    if (group === undefined) return null;
    return keptGroupSources(group).find((source) => source.path === path) ?? null;
  }

  /** The sources of each group as the scan's identity names them, without their texts. */
  sourcesByGroup(): Map<string, RepositorySource[]> {
    return new Map([...this.groups].map(([name, group]) => [name, keptGroupSources(group)]));
  }

  /** Every source as the scan's identity names it, without its text, in the order of a scan. */
  sources(): RepositorySource[] {
    return [...this.groups.values()].flatMap(keptGroupSources).sort(bySourcePath);
  }

  /** The version of the whole-file unit of each of these sources that has one, by source id. */
  fileUnitVersions(sources: readonly RepositorySource[]): Map<string, string> {
    const versions = new Map<string, string>();
    for (const [name, asked] of byGroup(sources, ({ path }) => path)) {
      const group = this.groups.get(name);
      if (group === undefined) continue;
      const wanted = new Set(asked.map(({ sourceId }) => sourceId));
      const held = keptGroupSources(group).map(({ sourceId }) => sourceId);
      for (const { source, unitVersionId } of keptGroupUnits(group, "file"))
        if (wanted.has(held[source]!)) versions.set(held[source]!, unitVersionId);
    }
    return versions;
  }

  /** Every unit's identity, in the order a scan gives them. */
  identities(): RepositorySourceUnitIdentity[] {
    const identities: RepositorySourceUnitIdentity[] = [];
    for (const group of this.groups.values()) {
      const sourceIds = keptGroupSources(group).map(({ sourceId }) => sourceId);
      for (const { source, ...unit } of keptGroupUnits(group))
        identities.push({ ...unit, sourceId: sourceIds[source]! });
    }
    return identities.sort(byUnit);
  }

  /** The versions of the units the sources at `paths` have. */
  versionsOf(paths: readonly string[]): Set<string> {
    const versions = new Set<string>();
    for (const [name, asked] of byGroup(paths, (path) => path)) {
      const group = this.groups.get(name);
      if (group === undefined) continue;
      const wanted = new Set(asked);
      const held = keptGroupSources(group).map(({ path }) => wanted.has(path));
      for (const { source, unitVersionId } of keptGroupUnits(group))
        if (held[source]) versions.add(unitVersionId);
    }
    return versions;
  }

  /** Of what is asked, the unit versions and units the scan holds; no unit is made for it. */
  held(asked: CitedUnits): CitedUnits {
    const held: CitedUnits = { versionIds: new Set(), unitIds: new Set() };
    const versionIds = askedIds(asked.versionIds);
    const unitIds = askedIds(asked.unitIds);
    for (const group of this.groups.values()) {
      addHeldIds(group.unitVersionIds, versionIds, held.versionIds);
      addHeldIds(group.unitIds, unitIds, held.unitIds);
    }
    return held;
  }

  /** Every unit, group by group, read one at a time. */
  *units(): Generator<UnitRow> {
    for (const group of this.groups.values()) yield* keptGroupUnits(group);
  }

  /** The scan's `contentSnapshotId`. */
  contentSnapshotId(): string {
    return this.partSnapshotId(({ contentDigest }) => contentDigest);
  }

  /** What `repositoryKnowledgePublicationSnapshotId` gives this scan. */
  publicationSnapshotId(): string {
    return this.partSnapshotId(({ publicationDigest }) => publicationDigest);
  }

  private partSnapshotId(digestOf: (group: KeptScanGroup) => string | null): string {
    return snapshotIdOfGroups(
      [...this.groups].flatMap(([name, group]) => {
        const digest = digestOf(group);
        return digest === null ? [] : [[name, digest] as const];
      }),
    );
  }

  /**
   * The index of the scan that holds each placed source, whether or not this one has a source at its
   * path, and none at the paths that are gone; null when an id is not one `stableId` makes. Only the
   * groups of those paths are read and hashed.
   */
  changed({ placed, gone }: ScanSourceChanges): KeptScanIndex | null {
    const groups = new Map(this.groups);
    const placedByGroup = byGroup(placed, ({ source }) => source.path);
    const goneByGroup = byGroup(gone, (path) => path);
    for (const name of new Set([...placedByGroup.keys(), ...goneByGroup.keys()])) {
      const parts = changedGroup(groups.get(name), {
        placed: placedByGroup.get(name) ?? [],
        gone: goneByGroup.get(name) ?? [],
      });
      // A scan has no group without a source.
      if (parts.sources.length === 0) {
        groups.delete(name);
        continue;
      }
      const group = keptScanGroup(parts.sources, parts.units);
      if (group === null) return null;
      groups.set(name, group);
    }
    return new KeptScanIndex(groups);
  }
}

/** The sources and units of a group after the changes in it, each in the scan's order. */
function changedGroup(
  kept: KeptScanGroup | undefined,
  { placed, gone }: ScanSourceChanges,
): { sources: RepositorySource[]; units: KeptUnit[] } {
  const earlier = kept === undefined ? [] : keptGroupSources(kept);
  const left = new Set([...gone, ...placed.map(({ source }) => source.path)]);
  const sources = [
    ...earlier.filter(({ path }) => !left.has(path)),
    ...placed.map(({ source }) => source),
  ].sort(bySourcePath);
  const positions = new Map(sources.map(({ path }, position) => [path, position]));
  const units = placed.flatMap(({ source, units: own }) =>
    own.map((unit) => keptUnit(unit, positions.get(source.path)!)),
  );
  if (kept !== undefined)
    for (const unit of keptGroupUnits(kept)) {
      const { path } = earlier[unit.source]!;
      if (!left.has(path)) units.push({ ...unit, source: positions.get(path)! });
    }
  return { sources, units: units.sort(byUnit) };
}

function byGroup<T>(items: readonly T[], pathOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = snapshotGroupOf(pathOf(item));
    const members = groups.get(name);
    if (members === undefined) groups.set(name, [item]);
    else members.push(item);
  }
  return groups;
}

/** The order `scanRepositoryKnowledge` gives sources. */
export function bySourcePath(
  left: Pick<RepositorySource, "path">,
  right: Pick<RepositorySource, "path">,
): number {
  return inOneOrder(left.path, right.path);
}

/** The order `scanRepositoryKnowledge` gives units. */
function byUnit(left: UnitRow, right: UnitRow): number {
  if (left.unitId !== right.unitId) return left.unitId < right.unitId ? -1 : 1;
  if (left.unitVersionId === right.unitVersionId) return 0;
  return left.unitVersionId < right.unitVersionId ? -1 : 1;
}
