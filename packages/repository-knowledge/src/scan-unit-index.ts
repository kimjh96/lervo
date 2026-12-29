import type { RepositoryKnowledgeScan, RepositorySourceUnitIdentity } from "./types.js";

const indexes = new WeakMap<object, Map<string, RepositorySourceUnitIdentity[]>>();

/**
 * Units grouped by source, built once per scan and kept in scan order. Looking units up per
 * source by filtering every unit was quadratic: in large repositories, one normalization
 * inspection kept a resident on a full CPU core.
 */
export function scanUnitsBySource<Unit extends RepositorySourceUnitIdentity>(
  scan: RepositoryKnowledgeScan<Unit>,
): ReadonlyMap<string, readonly Unit[]> {
  // Only this function fills the map, and it stores a scan's own units under that scan.
  let index = indexes.get(scan) as Map<string, Unit[]> | undefined;
  if (index === undefined) {
    index = new Map();
    for (const unit of scan.units) {
      const units = index.get(unit.sourceId);
      if (units === undefined) index.set(unit.sourceId, [unit]);
      else units.push(unit);
    }
    indexes.set(scan, index);
  }
  return index;
}
