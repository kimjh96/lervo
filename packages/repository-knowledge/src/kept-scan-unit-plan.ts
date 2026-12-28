/** Rows `start` to `end` of the kept columns, or of the added ones. */
interface UnitRun {
  from: "kept" | "added";
  start: number;
  end: number;
}

/** Which rows make the new columns: runs of kept rows, cut where a row leaves or enters. */
export function keptUnitPlan(input: {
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
