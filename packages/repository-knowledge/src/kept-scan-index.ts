import { repositorySourceCanEnterStructuralPublication } from "./publication-snapshot.js";
import { observedOnlySource } from "./scan-retention.js";
import { snapshotIdOfJson, snapshotSourceJson } from "./scan-snapshot-ids.js";
import type {
  KeyedPreparationProjection,
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnitIdentity,
} from "./types.js";

const KEPT_SCAN_INDEX_SCHEMA_VERSION = 1;
const SEPARATOR = ",";
/** Ids and canonical JSON segments are found by byte offset, so each column has one encoding. */
const JSON_ENCODING = "utf8";
const ID_ENCODING = "latin1";

/**
 * What a complete scan's identities are made of, in columns that one pass can replace a source in
 * (ADR-0990). Every row of an id column has the same width, and each column keeps the scan's order.
 */
interface ScanColumns {
  snapshotId: string;
  /** Bytes of text the scan retained, against the policy's `maxTotalBytes`. */
  textBytes: number;
  /** Each source's canonical JSON, each followed by a comma. */
  sources: Uint8Array;
  /** Where each source starts in `sources`, and at the end where the last one ends. */
  sourceStarts: Uint32Array;
  /** 1 for a source that enters the publication snapshot. */
  publishable: Uint8Array;
  unitIds: Uint8Array;
  /** Each unit version as a JSON string followed by a comma. */
  unitVersions: Uint8Array;
  /** The position of each unit's source. */
  unitSources: Uint32Array;
  /** 1 for a whole-file unit. */
  fileUnits: Uint8Array;
}

/** A source as the scan holds it now, with the units of its bytes. */
export interface ReplacedScanSource {
  source: RepositorySource;
  units: readonly RepositorySourceUnitIdentity[];
}

type UnitRow = Pick<RepositorySourceUnitIdentity, "unitId" | "unitVersionId">;

function retainedBytes(source: Pick<RepositorySource, "status" | "contentHash" | "byteCount">) {
  return source.status === "included" && source.contentHash !== null ? source.byteCount : 0;
}

function versionCell(unitVersionId: string): string {
  return `${JSON.stringify(unitVersionId)}${SEPARATOR}`;
}

/** Cells of one width as one column, or null when their widths differ. */
function fixedColumn(cells: readonly string[]): Uint8Array | null {
  const width = cells[0]?.length ?? 0;
  if (cells.some((cell) => cell.length !== width)) return null;
  const column = Buffer.from(cells.join(""), ID_ENCODING);
  return column.byteLength === width * cells.length ? column : null;
}

function bytesOf(column: Uint8Array): Buffer {
  return Buffer.from(column.buffer, column.byteOffset, column.byteLength);
}

/** A canonical JSON array's elements: a column without the comma after its last cell. */
function elements(column: Uint8Array): Uint8Array {
  return column.subarray(0, Math.max(0, column.byteLength - SEPARATOR.length));
}

/**
 * The identities of the scan a kept corpus was prepared from, so that a query after an edit makes
 * the new ones from the edited sources instead of scanning the repository again.
 */
export class KeptScanIndex {
  private constructor(private readonly columns: ScanColumns) {}

  /**
   * The index of a scan, or null for one whose edit a full scan has to judge: text released for
   * the budget changes what every other source may keep.
   */
  static of(scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>): KeptScanIndex | null {
    if (scan.coverage !== "complete" || scan.sources.some(observedOnlySource)) return null;
    const ordinals = new Map(scan.sources.map((source, ordinal) => [source.sourceId, ordinal]));
    const unitSources = new Uint32Array(scan.units.length);
    for (const [row, unit] of scan.units.entries()) {
      const ordinal = ordinals.get(unit.sourceId);
      if (ordinal === undefined) return null;
      unitSources[row] = ordinal;
    }
    const unitIds = fixedColumn(scan.units.map((unit) => unit.unitId));
    const unitVersions = fixedColumn(scan.units.map((unit) => versionCell(unit.unitVersionId)));
    if (unitIds === null || unitVersions === null) return null;
    const cells = scan.sources.map((source) =>
      Buffer.from(`${snapshotSourceJson(source)}${SEPARATOR}`, JSON_ENCODING),
    );
    return new KeptScanIndex({
      snapshotId: scan.snapshotId,
      textBytes: scan.sources.reduce((total, source) => total + retainedBytes(source), 0),
      sources: Buffer.concat(cells),
      sourceStarts: startsOf(cells),
      publishable: Uint8Array.from(scan.sources, (source) =>
        Number(repositorySourceCanEnterStructuralPublication(source)),
      ),
      unitIds,
      unitVersions,
      unitSources,
      fileUnits: Uint8Array.from(scan.units, (unit) => Number(unit.unitKind === "file")),
    });
  }

  /** The stored index of the scan `snapshotId` names, or null when it is not that one. */
  static restored(
    loaded: KeyedPreparationProjection | null,
    snapshotId: string,
  ): KeptScanIndex | null {
    const header = loaded?.header as
      { schemaVersion?: number; columns?: ScanColumns } | null | undefined;
    if (
      header?.schemaVersion !== KEPT_SCAN_INDEX_SCHEMA_VERSION ||
      header.columns?.snapshotId !== snapshotId
    )
      return null;
    return new KeptScanIndex(header.columns);
  }

  projection(): KeyedPreparationProjection {
    return {
      header: { schemaVersion: KEPT_SCAN_INDEX_SCHEMA_VERSION, columns: this.columns },
      entries: [],
    };
  }

  get snapshotId(): string {
    return this.columns.snapshotId;
  }

  get textBytes(): number {
    return this.columns.textBytes;
  }

  /** The source at `path` as the scan's identity names it, without its text. */
  source(path: string): RepositorySource | null {
    const ordinal = this.ordinalOf(path);
    return ordinal === null ? null : this.sourceAt(ordinal);
  }

  /** The versions of the units a source at `path` has. */
  versionsOf(paths: readonly string[]): Set<string> {
    const ordinals = new Set(paths.map((path) => this.ordinalOf(path)));
    const versions = new Set<string>();
    this.columns.unitSources.forEach((ordinal, row) => {
      if (ordinals.has(ordinal)) versions.add(this.unitAt(row).unitVersionId);
    });
    return versions;
  }

  /** Of the asked unit versions, those the scan holds. */
  heldVersions(asked: ReadonlySet<string>): Set<string> {
    const held = new Set<string>();
    if (asked.size === 0) return held;
    for (const { unitVersionId } of this.units())
      if (asked.has(unitVersionId)) held.add(unitVersionId);
    return held;
  }

  /** Every unit in the scan's order, read one at a time. */
  *units(): Generator<UnitRow> {
    for (let row = 0; row < this.columns.unitSources.length; row += 1) yield this.unitAt(row);
  }

  /** What `repositoryKnowledgePublicationSnapshotId` gives this scan. */
  publicationSnapshotId(): string {
    const { sources, sourceStarts, publishable, unitVersions, unitSources, fileUnits } =
      this.columns;
    const width = this.width(unitVersions);
    const sourceCells: Uint8Array[] = [];
    publishable.forEach((enters, ordinal) => {
      if (enters === 1)
        sourceCells.push(sources.subarray(sourceStarts[ordinal], sourceStarts[ordinal + 1]));
    });
    const unitCells: Uint8Array[] = [];
    fileUnits.forEach((file, row) => {
      if (file === 1 && publishable[unitSources[row]!] === 1)
        unitCells.push(unitVersions.subarray(row * width, (row + 1) * width));
    });
    return snapshotIdOfJson(
      elements(Buffer.concat(sourceCells)),
      elements(Buffer.concat(unitCells)),
    );
  }

  /**
   * The index of the scan that holds each given source, and its units, in place of the one at the
   * same path; null when the scan has no source there or an id has another width.
   */
  replacing(replacements: readonly ReplacedScanSource[]): KeptScanIndex | null {
    const { columns } = this;
    const replaced = new Map<number, ReplacedScanSource>();
    for (const replacement of replacements) {
      const ordinal = this.ordinalOf(replacement.source.path);
      if (ordinal === null) return null;
      replaced.set(ordinal, replacement);
    }
    let textBytes = columns.textBytes;
    const cells: Uint8Array[] = [];
    const publishable = columns.publishable.slice();
    for (let ordinal = 0; ordinal < publishable.length; ordinal += 1) {
      const replacement = replaced.get(ordinal);
      if (replacement === undefined) {
        cells.push(this.sourceCell(ordinal));
        continue;
      }
      const { source } = replacement;
      textBytes += retainedBytes(source) - retainedBytes(this.sourceAt(ordinal));
      publishable[ordinal] = Number(repositorySourceCanEnterStructuralPublication(source));
      cells.push(Buffer.from(`${snapshotSourceJson(source)}${SEPARATOR}`, JSON_ENCODING));
    }
    const units = this.replacedUnits(replaced);
    if (units === null) return null;
    const sources = Buffer.concat(cells);
    return new KeptScanIndex({
      snapshotId: snapshotIdOfJson(elements(sources), elements(units.unitVersions)),
      textBytes,
      sources,
      sourceStarts: startsOf(cells),
      publishable,
      ...units,
    });
  }

  /** The unit columns without the replaced sources' rows and with their new ones, in id order. */
  private replacedUnits(
    replaced: ReadonlyMap<number, ReplacedScanSource>,
  ): Pick<ScanColumns, "unitIds" | "unitVersions" | "unitSources" | "fileUnits"> | null {
    const { columns } = this;
    const rows = columns.unitSources.length;
    const added = [...replaced].flatMap(([ordinal, { units }]) =>
      units.map((unit) => ({ unit, ordinal, before: this.firstRowFrom(unit) })),
    );
    added.sort(
      (left, right) => left.before - right.before || (precedes(left.unit, right.unit) ? -1 : 1),
    );
    const addedIds = fixedColumn(added.map(({ unit }) => unit.unitId));
    const addedVersions = fixedColumn(added.map(({ unit }) => versionCell(unit.unitVersionId)));
    if (addedIds === null || addedVersions === null) return null;
    if (added.length > 0 && rows > 0) {
      if (addedIds.byteLength !== this.width(columns.unitIds) * added.length) return null;
      if (addedVersions.byteLength !== this.width(columns.unitVersions) * added.length) return null;
    }
    const plan = unitPlan({
      unitSources: columns.unitSources,
      replaced,
      insertions: added.map(({ before }) => before),
    });
    const gather = (kept: Uint8Array, fresh: Uint8Array): Uint8Array => {
      const width = rows > 0 ? this.width(kept) : fresh.byteLength / Math.max(1, added.length);
      return Buffer.concat(
        plan.map(({ from, start, end }) =>
          (from === "kept" ? kept : fresh).subarray(start * width, end * width),
        ),
      );
    };
    const unitSources = new Uint32Array(
      plan.reduce((total, run) => total + run.end - run.start, 0),
    );
    const addedSources = Uint32Array.from(added, ({ ordinal }) => ordinal);
    let row = 0;
    for (const { from, start, end } of plan) {
      const run = (from === "kept" ? columns.unitSources : addedSources).subarray(start, end);
      unitSources.set(run, row);
      row += run.length;
    }
    return {
      unitIds: gather(columns.unitIds, addedIds),
      unitVersions: gather(columns.unitVersions, addedVersions),
      unitSources,
      fileUnits: gather(
        columns.fileUnits,
        Uint8Array.from(added, ({ unit }) => Number(unit.unitKind === "file")),
      ),
    };
  }

  /** The first row whose unit does not come before `unit`. */
  private firstRowFrom(unit: UnitRow): number {
    let low = 0;
    let high = this.columns.unitSources.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (precedes(this.unitAt(middle), unit)) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  private unitAt(row: number): UnitRow {
    const cell = (column: Uint8Array): string => {
      const width = this.width(column);
      return bytesOf(column).toString(ID_ENCODING, row * width, (row + 1) * width);
    };
    const version = cell(this.columns.unitVersions);
    return {
      unitId: cell(this.columns.unitIds),
      // The cell is the id between two quotes, then the comma.
      unitVersionId: version.slice(1, -1 - SEPARATOR.length),
    };
  }

  private width(column: Uint8Array): number {
    return column.byteLength / Math.max(1, this.columns.unitSources.length);
  }

  private sourceCell(ordinal: number): Uint8Array {
    const { sources, sourceStarts } = this.columns;
    return sources.subarray(sourceStarts[ordinal], sourceStarts[ordinal + 1]);
  }

  private sourceAt(ordinal: number): RepositorySource {
    return JSON.parse(
      bytesOf(elements(this.sourceCell(ordinal))).toString(JSON_ENCODING),
    ) as RepositorySource;
  }

  /** A path occurs unescaped as this key's value only in its own source's JSON. */
  private ordinalOf(path: string): number | null {
    const { sources, sourceStarts } = this.columns;
    const at = bytesOf(sources).indexOf(`"path":${JSON.stringify(path)}${SEPARATOR}`);
    if (at < 0) return null;
    let low = 0;
    let high = sourceStarts.length - 1;
    while (high - low > 1) {
      const middle = (low + high) >>> 1;
      if (sourceStarts[middle]! <= at) low = middle;
      else high = middle;
    }
    return this.sourceAt(low).path === path ? low : null;
  }
}

/** The order `scanRepositoryKnowledge` gives units. */
function precedes(left: UnitRow, right: UnitRow): boolean {
  return (
    left.unitId < right.unitId ||
    (left.unitId === right.unitId && left.unitVersionId < right.unitVersionId)
  );
}

function startsOf(cells: readonly Uint8Array[]): Uint32Array {
  const starts = new Uint32Array(cells.length + 1);
  let start = 0;
  cells.forEach((cell, ordinal) => {
    start += cell.byteLength;
    starts[ordinal + 1] = start;
  });
  return starts;
}

/** Rows `start` to `end` of the kept columns, or of the added ones. */
interface UnitRun {
  from: "kept" | "added";
  start: number;
  end: number;
}

/** Which rows make the new columns: runs of kept rows, cut where a row leaves or enters. */
function unitPlan(input: {
  unitSources: Uint32Array;
  replaced: ReadonlyMap<number, unknown>;
  /** The kept row before which each added row goes, ascending. */
  insertions: readonly number[];
}): UnitRun[] {
  const { unitSources, replaced, insertions } = input;
  const plan: UnitRun[] = [];
  let start = 0;
  let added = 0;
  const keepUntil = (row: number) => {
    if (row > start) plan.push({ from: "kept", start, end: row });
  };
  const addAt = (row: number) => {
    const first = added;
    while (insertions[added] === row) added += 1;
    if (added === first) return;
    keepUntil(row);
    start = row;
    plan.push({ from: "added", start: first, end: added });
  };
  for (let row = 0; row < unitSources.length; row += 1) {
    if (insertions[added] === row) addAt(row);
    if (!replaced.has(unitSources[row]!)) continue;
    keepUntil(row);
    start = row + 1;
  }
  addAt(unitSources.length);
  keepUntil(unitSources.length);
  return plan;
}
