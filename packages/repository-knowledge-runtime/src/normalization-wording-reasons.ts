import type { WordingDifference } from "./normalization-wording-contract.js";
import { MAXIMUM_REASONS } from "./parked-source-record.js";

/**
 * What the next generation is told about the words its predecessor dropped (ADR-1200). The
 * difference stands before its passage, because a long reason loses its end when it is kept. There
 * are as many reasons as a rejection keeps; the last one counts the differences without room.
 */
export function wordingReasons(differences: readonly WordingDifference[]): string[] {
  const reasons = differences.map(
    ({ passage, difference }) =>
      `${difference} The rewrite left out the words marked ⟦ ⟧ here: "${passage.trim()}"`,
  );
  if (reasons.length <= MAXIMUM_REASONS) return reasons;
  const shown = reasons.slice(0, MAXIMUM_REASONS - 1);
  return [
    ...shown,
    `The rewrite dropped words with a meaning of their own in ${reasons.length - shown.length} more places. Keep every word that narrows, dates, or explains a statement.`,
  ];
}
