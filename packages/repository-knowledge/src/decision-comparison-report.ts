import {
  decisionDifferenceStands,
  decisionRecordAt,
  unknownDecisionComparisons,
  type UndeclaredDecisionDifference,
  type UnknownDecisionComparison,
} from "./decision-comparison-notice.js";
import type {
  DecisionComparisonStore,
  DecisionPair,
  DecisionPairState,
} from "./decision-comparison-store.js";

/** ADR-0930: the state of the comparison over the merged decision records, with its cost. */
export interface DecisionComparisonReport {
  /** Merged decision records the resident knows of. */
  records: number;
  /** Of them, the ones whose comparison ended with an answer for every part. */
  compared: number;
  /** Of them, the ones whose comparison ended with a part unanswered; the rest are not compared. */
  unanswered: number;
  /** The unanswered parts of merged records; none of them counts as agreeing. */
  unknown: UnknownDecisionComparison[];
  /** Decisions whose last try failed, with why; they are asked again. */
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
  /** When the store lost its earlier answers, kept pairs included; null when it never did. */
  restartedAt: string | null;
}

/** The path of each merged record, by its decision hash. */
const mergedPaths = (store: DecisionComparisonStore): Map<string, string> =>
  new Map([...store.decisionHashes()].map(([path, { decisionHash }]) => [decisionHash, path]));

const STATES = ["picked", "differs_once", "differs", "same", "unknown"] as const;

/** The merged records and their older ones whose text the report reads. */
export function reportedDecisionPaths(store: DecisionComparisonStore): string[] {
  const paths = mergedPaths(store);
  const reported = new Set<string>();
  for (const { record, reason, leftOut } of store.comparisons()) {
    const path = paths.get(record);
    if (path !== undefined && (reason !== null || leftOut > 0)) reported.add(path);
  }
  for (const pair of [...store.pairsIn("differs"), ...store.pairsIn("unknown")]) {
    const path = paths.get(pair.record);
    if (path !== undefined) reported.add(path).add(pair.older);
  }
  return [...reported];
}

/** `read` gives a record as the default branch holds it, or null when it does not. */
export function decisionComparisonReport(
  store: DecisionComparisonStore,
  read: (path: string) => string | null,
): DecisionComparisonReport {
  const paths = mergedPaths(store);
  const settled = store.settledRecords();
  const comparisons = store.comparisons();
  const kept = store.kept();
  const byState = new Map(STATES.map((state) => [state, store.pairsIn(state)]));
  const sum = (of: (comparison: (typeof comparisons)[number]) => number) =>
    comparisons.reduce((total, comparison) => total + of(comparison), 0);
  const differences: UndeclaredDecisionDifference[] = [];
  const unreadDifferences: UnknownDecisionComparison[] = [];
  for (const pair of byState.get("differs")!) {
    const { record, older } = pair;
    const recordPath = paths.get(record);
    if (recordPath === undefined) continue;
    const newRecord = decisionRecordAt(recordPath, read);
    const olderRecord = decisionRecordAt(older, read);
    if (newRecord === null || olderRecord === null) {
      const reason = `the default branch no longer holds ${newRecord === null ? recordPath : older}`;
      unreadDifferences.push({ path: recordPath, record, older, reason });
    } else if (decisionDifferenceStands({ pair, newRecord, olderRecord, kept }))
      differences.push({ recordPath, pair });
  }
  const unknownPairs = new Map<string, DecisionPair[]>();
  for (const pair of byState.get("unknown")!)
    unknownPairs.set(pair.record, [...(unknownPairs.get(pair.record) ?? []), pair]);
  const unanswered = comparisons.flatMap((comparison) => {
    const path = paths.get(comparison.record);
    if (path === undefined || !settled.has(comparison.record)) return [];
    const pairs = unknownPairs.get(comparison.record) ?? [];
    if (pairs.length === 0 && comparison.reason === null && comparison.leftOut === 0) return [];
    const newRecord = decisionRecordAt(path, read);
    return newRecord === null
      ? [{ path, record: comparison.record, older: null, reason: "the record cannot be read" }]
      : unknownDecisionComparisons({ newRecord, comparison, pairs, read });
  });
  const unknown = [...unreadDifferences, ...unanswered];
  const partly = new Set(unknown.map(({ record }) => record));
  return {
    records: paths.size,
    compared: [...paths.keys()].filter((record) => settled.has(record) && !partly.has(record))
      .length,
    unanswered: [...partly].filter((record) => settled.has(record)).length,
    unknown,
    unfinished: comparisons.flatMap(({ path, reason, retryAt }) =>
      reason === null || retryAt === null ? [] : [{ path, reason }],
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
    restartedAt: store.restartedAt(),
  };
}
