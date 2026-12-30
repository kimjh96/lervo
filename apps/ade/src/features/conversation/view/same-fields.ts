/**
 * Whether two records hold the same values, the fields named in `apart` aside, which their caller
 * compares by value. Every mounted row asks this each time the list is drawn, so it makes nothing:
 * zustand's `shallow` lists both records' entries, and a row's took 165 KB for each item that
 * arrived (pli_145a766b).
 */
export function sameFields<Fields extends object>(
  before: Fields | undefined,
  after: Fields | undefined,
  apart: readonly (keyof Fields)[] = [],
): boolean {
  if (before === after) return true;
  if (before === undefined || after === undefined) return false;
  for (const field in before)
    if (!apart.includes(field) && !Object.is(before[field], after[field])) return false;
  for (const field in after) if (!(field in before) && !apart.includes(field)) return false;
  return true;
}
