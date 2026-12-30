// The limits a test's hook steps run with: ample ones, unless the test sets those it means
// (ADR-1128). This module owns the table and is the only one that changes it.
const AMPLE_MS = 60_000;

/** @type {Record<string, number>} */
const table = {};

/** The table, with an ample limit for each step the product limits. */
export function ampleHookLimits(product) {
  for (const step of Object.keys(product)) table[step] = AMPLE_MS;
  return table;
}

/** Sets `limits` for the running test; the returned function gives back what stood before. */
export function limitHookSteps(limits) {
  const before = { ...table };
  Object.assign(table, limits);
  return () => void Object.assign(table, before);
}
