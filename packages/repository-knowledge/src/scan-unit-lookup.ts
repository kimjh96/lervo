import { scanUnitsBySource } from "./scan-unit-index.js";
import type {
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnitIdentity,
} from "./types.js";

/** Unit versions and units, by id: what a claim, a relation, or a concept cites. */
export interface CitedUnits {
  versionIds: Set<string>;
  unitIds: Set<string>;
}

/** What answers for the units of a scan without giving them all. */
export interface ScanUnitLookup {
  /** Of what is asked, the unit versions and units the scan holds. */
  held(asked: CitedUnits): CitedUnits;
  /** Whether the scan has a unit of this source of its own. */
  hasUnitOf(source: RepositorySource): boolean;
}

interface UnitsOfScan {
  units: Iterable<Pick<RepositorySourceUnitIdentity, "unitId" | "unitVersionId">>;
}

const lookups = new WeakMap<object, ScanUnitLookup>();

/**
 * Names what answers for the units of a scan that makes them only when they are asked for. A copy
 * of the scan with other units is another object, and answers from its own.
 */
export function nameScanUnitLookup(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
  lookup: ScanUnitLookup,
): void {
  lookups.set(scan, lookup);
}

/**
 * Of what is asked, the unit versions and units the scan holds. A repository has hundreds of
 * thousands of units and few of them are cited, so no index of all units is made, and with nothing
 * asked no unit is read at all.
 */
export function heldScanUnits(scan: UnitsOfScan, asked: CitedUnits): CitedUnits {
  const held: CitedUnits = { versionIds: new Set(), unitIds: new Set() };
  if (asked.versionIds.size === 0 && asked.unitIds.size === 0) return held;
  const lookup = lookups.get(scan);
  if (lookup !== undefined) return lookup.held(asked);
  for (const { unitId, unitVersionId } of scan.units) {
    if (asked.versionIds.has(unitVersionId)) held.versionIds.add(unitVersionId);
    if (asked.unitIds.has(unitId)) held.unitIds.add(unitId);
  }
  return held;
}

/** Whether the scan has a unit of one of its sources. */
export function scanHasUnitOf(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
  source: RepositorySource,
): boolean {
  return lookups.get(scan)?.hasUnitOf(source) ?? scanUnitsBySource(scan).has(source.sourceId);
}
