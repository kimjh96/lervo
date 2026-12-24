import { decisionDifferenceStands, decisionRecordAt } from "./decision-comparison-notice.js";
import type { UndeclaredDecisionDifference } from "./decision-comparison-notice.js";
import type { DecisionComparisonStore, DecisionPairState } from "./decision-comparison-store.js";

/** ADR-0928: the state of the comparison over the merged decision records, with its cost. */
export interface DecisionComparisonReport {
  /** Merged decision records the resident knows of. */
  records: number;
  /** Of them, the ones whose picked pairs all have an answer. */
  compared: number;
  /** Decisions whose comparison ended without an answer or whose last try failed, with why. */
  unfinished: { path: string; reason: string }[];
  /** Pairs by state, drafts included; `unknown` never counts as agreeing. */
  pairs: Record<DecisionPairState, number>;
  /** Merged pairs that differ while no header says so and no agent kept them. */
  differences: UndeclaredDecisionDifference[];
  /** Differences an agent answered can both be followed: the count of possible wrong findings. */
  kept: number;
  /** Older records no pick was shown because the list was full. */
  leftOut: number;
  calls: number;
  tokens: number;
  /** Calls whose tokens the provider did not report; `tokens` leaves them out. */
  unmeasuredCalls: number;
}

const STATES = ["picked", "differs_once", "differs", "same", "unknown"] as const;

export function decisionComparisonReport(
  store: DecisionComparisonStore,
  read: (path: string) => string | null,
): DecisionComparisonReport {
  const paths = new Map(
    [...store.decisionHashes()].map(([path, { decisionHash }]) => [decisionHash, path]),
  );
  const settled = store.settledRecords();
  const comparisons = store.comparisons();
  const kept = store.kept();
  const byState = new Map(STATES.map((state) => [state, store.pairsIn(state)]));
  const sum = (of: (comparison: (typeof comparisons)[number]) => number) =>
    comparisons.reduce((total, comparison) => total + of(comparison), 0);
  const differences = byState.get("differs")!.flatMap((pair) => {
    const recordPath = paths.get(pair.record);
    if (recordPath === undefined) return [];
    const newRecord = decisionRecordAt(recordPath, read);
    const olderRecord = decisionRecordAt(pair.older, read);
    return newRecord !== null &&
      olderRecord !== null &&
      decisionDifferenceStands({ pair, newRecord, olderRecord, kept })
      ? [{ recordPath, pair }]
      : [];
  });
  return {
    records: paths.size,
    compared: [...paths.keys()].filter((record) => settled.has(record)).length,
    unfinished: comparisons.flatMap(({ path, reason }) =>
      reason === null ? [] : [{ path, reason }],
    ),
    pairs: Object.fromEntries(STATES.map((state) => [state, byState.get(state)!.length])) as Record<
      DecisionPairState,
      number
    >,
    differences,
    kept: kept.length,
    leftOut: sum((comparison) => comparison.leftOut),
    calls: sum((comparison) => comparison.calls),
    tokens: sum((comparison) => comparison.tokens),
    unmeasuredCalls: sum((comparison) => comparison.unmeasuredCalls),
  };
}
