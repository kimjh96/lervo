import { STABLE_ID_DIGITS } from "./integrity.js";
import { repositorySourceCanEnterStructuralPublication } from "./publication-snapshot.js";
import { snapshotSourceJson } from "./scan-snapshot-ids.js";
import { snapshotGroupDigest } from "./snapshot-groups.js";
import type { RepositorySource, RepositorySourceUnitIdentity } from "./types.js";

/** Canonical JSON escapes every line break, so one can stand between two sources. */
const SOURCE_SEPARATOR = "\n";
const ID_BYTES = STABLE_ID_DIGITS / 2;

/** Ids with one prefix, their digits as bytes. */
interface IdColumn {
  prefix: string;
  digits: Uint8Array;
}

/**
 * One snapshot group of a kept scan index (ADR-0990), as it is stored: its part of the scan's
 * identities, in the scan's order, without an object per source or unit.
 */
export interface KeptScanGroup {
  digest: string;
  /** The digest of the group's part of the publication snapshot, or null when it has none. */
  publicationDigest: string | null;
  /** Bytes of text the group's sources retain, against the policy's `maxTotalBytes`. */
  textBytes: number;
  /** The sources' canonical JSON, one per line. */
  sources: Uint8Array;
  unitIds: IdColumn;
  unitVersionIds: IdColumn;
  /** The position of each unit's source in the group. */
  unitSources: Uint32Array;
  /** 1 for a whole-file unit. */
  fileUnits: Uint8Array;
}

/** A unit as its group holds it: `source` is the position of its source there. */
export interface KeptUnit {
  unitId: string;
  unitVersionId: string;
  source: number;
  file: boolean;
}

export function keptUnit(unit: RepositorySourceUnitIdentity, source: number): KeptUnit {
  const { unitId, unitVersionId, unitKind } = unit;
  return { unitId, unitVersionId, source, file: unitKind === "file" };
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
  const publication = groupPublication(sources, json, units);
  return {
    digest: snapshotGroupDigest({
      sources: json,
      unitVersionIds: units.map(({ unitVersionId }) => unitVersionId),
    }),
    publicationDigest:
      publication.sources.length === 0
        ? null
        : snapshotGroupDigest({
            sources: publication.sources.map((source) => source.json),
            unitVersionIds: publication.units.map(({ unitVersionId }) => unitVersionId),
          }),
    textBytes: sources.reduce((total, source) => total + retainedBytes(source), 0),
    sources: Buffer.from(json.join(SOURCE_SEPARATOR)),
    unitIds,
    unitVersionIds,
    unitSources: Uint32Array.from(units, ({ source }) => source),
    fileUnits: Uint8Array.from(units, ({ file }) => Number(file)),
  };
}

export function keptGroupSources(group: KeptScanGroup): RepositorySource[] {
  return sourceLines(group).map((json) => JSON.parse(json) as RepositorySource);
}

/** The group's units, or its whole-file units alone, read one at a time. */
export function* keptGroupUnits(
  group: KeptScanGroup,
  { wholeFiles = false }: { wholeFiles?: boolean } = {},
): Generator<KeptUnit> {
  const unitId = idReader(group.unitIds);
  const unitVersionId = idReader(group.unitVersionIds);
  for (let row = 0; row < group.unitSources.length; row += 1) {
    if (wholeFiles && group.fileUnits[row] !== 1) continue;
    yield {
      unitId: unitId(row),
      unitVersionId: unitVersionId(row),
      source: group.unitSources[row]!,
      file: group.fileUnits[row] === 1,
    };
  }
}

/** What the publication snapshot takes from the group: its sources there and their file units. */
export function keptGroupPublication(group: KeptScanGroup) {
  if (group.publicationDigest === null) return { sources: [], units: [] };
  const wholeFiles = [...keptGroupUnits(group, { wholeFiles: true })];
  return groupPublication(keptGroupSources(group), sourceLines(group), wholeFiles);
}

function groupPublication(
  sources: readonly RepositorySource[],
  json: readonly string[],
  units: readonly KeptUnit[],
): { sources: { path: string; json: string }[]; units: KeptUnit[] } {
  const enters = sources.map(repositorySourceCanEnterStructuralPublication);
  return {
    sources: sources.flatMap(({ path }, position) =>
      enters[position]! ? [{ path, json: json[position]! }] : [],
    ),
    units: units.filter(({ file, source }) => file && enters[source]!),
  };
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
