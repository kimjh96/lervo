import { decisionQuoteHeld } from "./decision-comparison-contract.js";
import type {
  DecisionComparison,
  DecisionComparisonStore,
  DecisionPair,
  KeptDecisionPair,
} from "./decision-comparison-store.js";
import {
  decisionChangeDeclared,
  decisionTextHash,
  type DecisionRecordIdentity,
} from "./decision-record-text.js";
import { documentAdr } from "./relation-web-extraction.js";

/** Differences one message shows; the command lists every one. */
const SHOWN_DIFFERENCES = 3;

/** Two records that decide differently while neither header says so. */
export interface UndeclaredDecisionDifference {
  recordPath: string;
  pair: DecisionPair;
}

/** A new decision whose comparison has not finished, and why, when a try failed. */
export interface WaitingDecisionComparison {
  path: string;
  reason: string | null;
}

export interface CheckoutDecisionComparisons {
  differences: UndeclaredDecisionDifference[];
  waiting: WaitingDecisionComparison[];
}

/** Whether a decision still has a question to ask: its pick, a judgment, or a confirmation. */
export function decisionComparisonOpen(
  comparison: DecisionComparison | null,
  pairs: readonly DecisionPair[],
): boolean {
  return (
    comparison === null ||
    comparison.pickedAt === null ||
    pairs.some((pair) => pair.state === "picked" || pair.state === "differs_once")
  );
}

/**
 * Whether a pair found different still is, unsaid: both quoted statements still stand, neither
 * header declares the change, and no agent answered that both can be followed.
 */
export function decisionDifferenceStands(input: {
  pair: DecisionPair;
  newRecord: DecisionRecordIdentity;
  olderRecord: DecisionRecordIdentity;
  kept: readonly KeptDecisionPair[];
}): boolean {
  const { pair, newRecord, olderRecord, kept } = input;
  const both = (quotes: { olderQuote: string; newQuote: string }) =>
    decisionQuoteHeld(olderRecord.content, quotes.olderQuote) &&
    decisionQuoteHeld(newRecord.content, quotes.newQuote);
  return (
    pair.state === "differs" &&
    both(pair) &&
    !decisionChangeDeclared(newRecord, olderRecord) &&
    !kept.some((entry) => entry.older === pair.older && both(entry))
  );
}

/** The repository's file as a record, or null when it is not there. */
export function decisionRecordAt(
  path: string,
  read: (path: string) => string | null,
): DecisionRecordIdentity | null {
  const content = read(path);
  return content === null ? null : { path, adr: documentAdr(path, content), content };
}

/**
 * What the comparisons this checkout asked for say about its files as they are now. A record whose
 * decision changed since is not compared yet, so an earlier answer is never shown for it.
 */
export function checkoutDecisionComparisons(input: {
  store: DecisionComparisonStore;
  checkout: string;
  read: (path: string) => string | null;
}): CheckoutDecisionComparisons {
  const { store, checkout, read } = input;
  const result: CheckoutDecisionComparisons = { differences: [], waiting: [] };
  const requests = store.requests(checkout);
  if (requests.length === 0) return result;
  const kept = store.kept();
  for (const { path } of requests) {
    const newRecord = decisionRecordAt(path, read);
    if (newRecord === null) continue;
    const record = decisionTextHash(newRecord.content, newRecord.adr);
    const comparison = store.comparison(record);
    const pairs = store.pairs(record);
    if (decisionComparisonOpen(comparison, pairs))
      result.waiting.push({ path, reason: comparison?.reason ?? null });
    for (const pair of pairs) {
      const olderRecord = decisionRecordAt(pair.older, read);
      if (olderRecord !== null && decisionDifferenceStands({ pair, newRecord, olderRecord, kept }))
        result.differences.push({ recordPath: path, pair });
    }
  }
  return result;
}

function differenceLines({ recordPath, pair }: UndeclaredDecisionDifference): string[] {
  return [
    `- ${recordPath} decides differently from ${pair.older}, and neither header says so.`,
    `  Older: "${pair.olderQuote}"`,
    `  New: "${pair.newQuote}"`,
  ];
}

/**
 * The words an agent reads about its new decisions, or null without a difference. It names the
 * two statements and every way to settle them; nothing here stops a commit, a push, or a merge.
 */
export function decisionDifferenceText(
  differences: readonly UndeclaredDecisionDifference[],
): string | null {
  if (differences.length === 0) return null;
  const more = differences.length - SHOWN_DIFFERENCES;
  return [
    "Lervo compared this checkout's new decision records with the older ones (two model answers per pair; they can be wrong):",
    ...differences.slice(0, SHOWN_DIFFERENCES).flatMap(differenceLines),
    ...(more > 0 ? [`- ${more} more: \`lervo knowledge decisions\`.`] : []),
    "For each, name the older record in the new record's `Amends:` or `Supersedes:` header line with the part it changes, or change the new decision. When both can be followed as written, run `lervo knowledge decisions keep <new record> <older record> --reason <text>`.",
  ].join("\n");
}

/** One line for decisions still being compared, or null; they are not known to agree. */
export function decisionWaitingText(waiting: readonly WaitingDecisionComparison[]): string | null {
  if (waiting.length === 0) return null;
  const named = waiting
    .slice(0, SHOWN_DIFFERENCES)
    .map(({ path, reason }) => (reason === null ? path : `${path} (last try: ${reason})`));
  const more = waiting.length - named.length;
  return `Not compared with older decision records yet: ${named.join(", ")}${more > 0 ? `, and ${more} more` : ""}. \`lervo knowledge decisions\` shows the result.`;
}
