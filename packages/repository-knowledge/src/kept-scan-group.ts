import { STABLE_ID_DIGITS } from "./integrity.js";
import { repositorySourceCanEnterStructuralPublication } from "./publication-snapshot.js";
import {
  contentSnapshotSource,
  contentSnapshotUnit,
  snapshotSourceJson,
  sourceWithoutText,
} from "./scan-snapshot-ids.js";
import { snapshotGroupDigest } from "./snapshot-groups.js";
import type { RepositorySource, RepositorySourceUnitIdentity, SourceUnitKind } from "./types.js";

/** JSON without spaces escapes every line break, so one can stand between two sources. */
const SOURCE_SEPARATOR = "\n";
const ID_BYTES = STABLE_ID_DIGITS / 2;
/** The bytes of an unsigned 32-bit number. */
const HEAD_BYTES = 4;

/** Ids with one prefix, their digits as bytes. */
interface IdColumn {
  prefix: string;
  digits: Uint8Array;
}

/** The kind of each unit: `codes` holds its position in `names`. */
interface UnitKindColumn {
  names: SourceUnitKind[];
  codes: Uint8Array;
}

/**
 * One snapshot group of a kept scan index (ADR-0990), as it is stored: its part of the scan's
 * identities, in the scan's order, without an object per source or unit.
 */
export interface KeptScanGroup {
  digest: string;
  /** The digest of the group's part of the content snapshot, or null when it has none. */
  contentDigest: string | null;
  /** The digest of the group's part of the publication snapshot, or null when it has none. */
  publicationDigest: string | null;
  /** Bytes of text the group's sources retain, against the policy's `maxTotalBytes`. */
  textBytes: number;
  /**
   * The sources without their texts, one JSON per line, each with its keys in the scan's order: the
   * inventory a structural publication writes follows that order.
   */
  sources: Uint8Array;
  unitIds: IdColumn;
  unitVersionIds: IdColumn;
  /** The position of each unit's source in the group. */
  unitSources: Uint32Array;
  unitKinds: UnitKindColumn;
}

/** A unit as its group holds it: `source` is the position of its source there. */
export interface KeptUnit {
  unitId: string;
  unitVersionId: string;
  source: number;
  unitKind: SourceUnitKind;
}

export function keptUnit(unit: RepositorySourceUnitIdentity, source: number): KeptUnit {
  const { unitId, unitVersionId, unitKind } = unit;
  return { unitId, unitVersionId, source, unitKind };
}

/** The group of these sources and units, or null when an id is not one `stableId` makes. */
export function keptScanGroup(
  sources: readonly RepositorySource[],
  units: readonly KeptUnit[],
): KeptScanGroup | null {
  const unitIds = idColumn(units.map(({ unitId }) => unitId));
  const unitVersionIds = idColumn(units.map(({ unitVersionId }) => unitVersionId));
  if (unitIds === null || unitVersionIds === null) return null;
  const json = sources.map(snapshotSourceJson);
  const digest = groupDigest(json, units);
  return {
    digest,
    // Most groups hold nothing the content snapshot leaves out, and are then the same group.
    contentDigest: sources.every(contentSnapshotSource)
      ? digest
      : partDigest(
          json.filter((_, position) => contentSnapshotSource(sources[position]!)),
          units.filter(contentSnapshotUnit),
        ),
    publicationDigest: publicationDigest(sources, json, units),
    textBytes: sources.reduce((total, source) => total + retainedBytes(source), 0),
    sources: Buffer.from(
      sources.map((source) => JSON.stringify(sourceWithoutText(source))).join(SOURCE_SEPARATOR),
    ),
    unitIds,
    unitVersionIds,
    unitSources: Uint32Array.from(units, ({ source }) => source),
    unitKinds: kindColumn(units),
  };
}

export function keptGroupSources(group: KeptScanGroup): RepositorySource[] {
  return sourceLines(group).map((json) => JSON.parse(json) as RepositorySource);
}

/** The group's units, or those of one kind, read one at a time. */
export function* keptGroupUnits(
  group: KeptScanGroup,
  unitKind?: SourceUnitKind,
): Generator<KeptUnit> {
  const only = unitKind === undefined ? undefined : group.unitKinds.names.indexOf(unitKind);
  const unitId = idReader(group.unitIds);
  const unitVersionId = idReader(group.unitVersionIds);
  for (let row = 0; row < group.unitSources.length; row += 1) {
    if (only !== undefined && group.unitKinds.codes[row] !== only) continue;
    yield {
      unitId: unitId(row),
      unitVersionId: unitVersionId(row),
      source: group.unitSources[row]!,
      unitKind: group.unitKinds.names[group.unitKinds.codes[row]!]!,
    };
  }
}

/** Ids to look for in a column: whole, and by their first digits, which a row is told apart by. */
export interface AskedIds {
  ids: ReadonlySet<string>;
  heads: ReadonlySet<number>;
}

export function askedIds(ids: ReadonlySet<string>): AskedIds {
  const heads = new Set<number>();
  for (const id of ids) {
    const digits = id.slice(-STABLE_ID_DIGITS);
    heads.add(Number.parseInt(digits.slice(0, HEAD_BYTES * 2), 16));
  }
  return { ids, heads };
}

/** Adds the asked ids a column holds to `held`. Only a row whose first digits fit becomes text. */
export function addHeldIds(column: IdColumn, { ids, heads }: AskedIds, held: Set<string>): void {
  if (ids.size === 0) return;
  const { buffer, byteOffset, byteLength } = column.digits;
  const digits = new DataView(buffer, byteOffset, byteLength);
  const idOf = idReader(column);
  for (let at = 0; at < byteLength; at += ID_BYTES) {
    if (!heads.has(digits.getUint32(at))) continue;
    const id = idOf(at / ID_BYTES);
    if (ids.has(id)) held.add(id);
  }
}

function groupDigest(sources: string[], units: readonly KeptUnit[]): string {
  const unitVersionIds = units.map(({ unitVersionId }) => unitVersionId);
  return snapshotGroupDigest({ sources, unitVersionIds });
}

/** The digest of a part of a group, or null for one without a source: no snapshot names it. */
function partDigest(sources: string[], units: readonly KeptUnit[]): string | null {
  return sources.length === 0 ? null : groupDigest(sources, units);
}

/** Of what the publication snapshot takes from a group: its sources there and their file units. */
function publicationDigest(
  sources: readonly RepositorySource[],
  json: readonly string[],
  units: readonly KeptUnit[],
): string | null {
  const enters = sources.map(repositorySourceCanEnterStructuralPublication);
  return partDigest(
    json.filter((_, position) => enters[position]!),
    units.filter(({ unitKind, source }) => unitKind === "file" && enters[source]!),
  );
}

function kindColumn(units: readonly KeptUnit[]): UnitKindColumn {
  const names = [...new Set(units.map(({ unitKind }) => unitKind))];
  return { names, codes: Uint8Array.from(units, ({ unitKind }) => names.indexOf(unitKind)) };
}

function retainedBytes({ status, contentHash, byteCount }: RepositorySource): number {
  return status === "included" && contentHash !== null ? byteCount : 0;
}

function sourceLines({ sources }: KeptScanGroup): string[] {
  return sources.byteLength === 0 ? [] : bytesOf(sources).toString().split(SOURCE_SEPARATOR);
}

function bytesOf(column: Uint8Array): Buffer {
  return Buffer.from(column.buffer, column.byteOffset, column.byteLength);
}

function idColumn(ids: readonly string[]): IdColumn | null {
  const prefix = ids[0]?.slice(0, -STABLE_ID_DIGITS) ?? "";
  if (ids.some((id) => id.length !== prefix.length + STABLE_ID_DIGITS || !id.startsWith(prefix)))
    return null;
  const digits = ids.map((id) => id.slice(prefix.length)).join("");
  const column = Buffer.from(digits, "hex");
  // Decoding stops at the first character that is no digit, and forgets the case of a letter.
  return column.toString("hex") === digits ? { prefix, digits: column } : null;
}

function idReader({ prefix, digits }: IdColumn): (row: number) => string {
  const bytes = bytesOf(digits);
  return (row) => prefix + bytes.toString("hex", row * ID_BYTES, (row + 1) * ID_BYTES);
}
