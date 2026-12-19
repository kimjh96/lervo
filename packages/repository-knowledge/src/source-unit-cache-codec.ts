import type { RepositorySource, RepositorySourceUnit } from "./types.js";

export type ReadableSource = RepositorySource & { content: string; contentHash: string };
/** A whole unit as the process-wide extraction memo keeps it; it never leaves the process. */
export type PackedSourceUnit = [
  id: string,
  version: string,
  hash: string,
  kind: RepositorySourceUnit["unitKind"],
  locator: string,
  startByte: number,
  endByte: number,
  startLine: number,
  endLine: number,
  title: string | null,
];

export function packSourceUnits(units: readonly RepositorySourceUnit[]): PackedSourceUnit[] {
  return units.map((unit) => [
    unit.unitId,
    unit.unitVersionId,
    unit.unitHash,
    unit.unitKind,
    unit.locator,
    unit.range.startByte,
    unit.range.endByte,
    unit.range.startLine,
    unit.range.endLine,
    unit.title ?? null,
  ]);
}

/** Unpacking reads only a source's identity and hash, never its text. */
export function unpackSourceUnits(
  source: RepositorySource & { contentHash: string },
  units: PackedSourceUnit[],
): RepositorySourceUnit[] {
  return units.map(
    ([
      unitId,
      unitVersionId,
      unitHash,
      unitKind,
      locator,
      startByte,
      endByte,
      startLine,
      endLine,
      title,
    ]) => ({
      unitId,
      unitVersionId,
      sourceId: source.sourceId,
      sourceHash: source.contentHash,
      unitHash,
      unitKind,
      path: source.path,
      locator,
      range: { startByte, endByte, startLine, endLine },
      ...(title === null ? {} : { title }),
    }),
  );
}
