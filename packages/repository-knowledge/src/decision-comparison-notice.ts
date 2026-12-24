import { DECISION_RECORD_TOO_LONG, decisionQuoteHeld } from "./decision-comparison-contract.js";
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

/** Entries of one kind that one message shows; the command lists every one. */
const SHOWN_ENTRIES = 3;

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

/** A part of a finished comparison that has no answer: it is not known whether the two agree. */
export interface UnknownDecisionComparison {
  path: string;
  /** `decisionTextHash` of the new record. */
  record: string;
  /** Null when the reason holds for the record as a whole, not for one older record. */
  older: string | null;
  reason: string;
}

export interface CheckoutDecisionComparisons {
  differences: UndeclaredDecisionDifference[];
  unknown: UnknownDecisionComparison[];
  waiting: WaitingDecisionComparison[];
  /** When the store lost what it knew about this checkout, or may have; null when it did not. */
  restartedAt: string | null;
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

/**
 * What a finished comparison leaves without an answer: a record too long to read, older records
 * the list had no room for, and a pair without a usable answer. A pair needs none when a header
 * declares its change or its older record is gone.
 */
export function unknownDecisionComparisons(input: {
  newRecord: DecisionRecordIdentity;
  comparison: DecisionComparison | null;
  pairs: readonly DecisionPair[];
  read: (path: string) => string | null;
}): UnknownDecisionComparison[] {
  const { newRecord, comparison, pairs, read } = input;
  if (comparison === null || comparison.pickedAt === null) return [];
  const { record, reason, leftOut } = comparison;
  const entry = (older: string | null, why: string): UnknownDecisionComparison => ({
    path: newRecord.path,
    record,
    older,
    reason: why,
  });
  if (reason === DECISION_RECORD_TOO_LONG)
    return [entry(null, "the new record is too long to compare")];
  const unanswered = pairs.flatMap((pair) => {
    const olderRecord = pair.state === "unknown" ? decisionRecordAt(pair.older, read) : null;
    return olderRecord === null || decisionChangeDeclared(newRecord, olderRecord)
      ? []
      : [entry(pair.older, pair.why || "the answer gave no reason")];
  });
  return leftOut === 0
    ? unanswered
    : [...unanswered, entry(null, `${leftOut} older records did not fit in the list`)];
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
  const result: CheckoutDecisionComparisons = {
    differences: [],
    unknown: [],
    waiting: [],
    restartedAt: store.lostRequests(checkout) === 0 ? null : store.restartedAt(),
  };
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
    result.unknown.push(...unknownDecisionComparisons({ newRecord, comparison, pairs, read }));
    for (const pair of pairs) {
      if (pair.state !== "differs" && pair.state !== "unknown") continue;
      const olderRecord = decisionRecordAt(pair.older, read);
      // The checkout may stand before the older record's merge; the merge brings the two together.
      if (olderRecord === null) {
        const named = { path: pair.older, adr: null, content: "" };
        if (!decisionChangeDeclared(newRecord, named))
          result.unknown.push({
            path,
            record,
            older: pair.older,
            reason: "the older record is not in this checkout",
          });
      } else if (decisionDifferenceStands({ pair, newRecord, olderRecord, kept }))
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
  const more = differences.length - SHOWN_ENTRIES;
  return [
    "Lervo compared this checkout's new decision records with the older ones (two model answers per pair; they can be wrong):",
    ...differences.slice(0, SHOWN_ENTRIES).flatMap(differenceLines),
    ...(more > 0 ? [`- ${more} more: \`lervo knowledge decisions\`.`] : []),
    "For each, name the older record in the new record's `Amends:` or `Supersedes:` header line with the part it changes, or change the new decision. When both can be followed as written, run `lervo knowledge decisions keep <new record> <older record> --reason <text>`.",
  ].join("\n");
}

/** Why a finding is gone or not there yet, and why a pair an agent kept is shown again. */
export function decisionRestartText(restartedAt: string): string {
  return `Lervo could not read its earlier comparisons and started them again at ${restartedAt} [decision_comparison_restarted]. It compares this checkout's decision records again, and until then what it had found about them is not shown; a pair kept before that has to be kept again.`;
}

/** After a restart, when Git could not say which records the checkout has to ask about again. */
export function decisionUnlistedText(): string {
  return "Lervo could not list the decision records this checkout added or changed, so it could not ask for their comparison again [decision_comparison_unlisted]. Whether a record not named here differs from older ones is unknown; the next commit that changes a record asks for it.";
}

/** The comparisons that ended without an answer, or null; none of them is known to agree. */
export function decisionUnknownText(unknown: readonly UnknownDecisionComparison[]): string | null {
  if (unknown.length === 0) return null;
  const more = unknown.length - SHOWN_ENTRIES;
  return [
    "Lervo could not tell whether these new decision records differ from older ones [decision_comparison_unknown]:",
    ...unknown
      .slice(0, SHOWN_ENTRIES)
      .map(({ path, older, reason }) => `- ${path} and ${older ?? "older records"}: ${reason}.`),
    ...(more > 0 ? [`- ${more} more: \`lervo knowledge decisions\`.`] : []),
    "Read the older record before relying on both. When the new one changes it, name it in the `Amends:` or `Supersedes:` header line.",
  ].join("\n");
}

/** One line for decisions still being compared, or null; they are not known to agree. */
export function decisionWaitingText(waiting: readonly WaitingDecisionComparison[]): string | null {
  if (waiting.length === 0) return null;
  const named = waiting
    .slice(0, SHOWN_ENTRIES)
    .map(({ path, reason }) => (reason === null ? path : `${path} (last try: ${reason})`));
  const more = waiting.length - named.length;
  return `Not compared with older decision records yet: ${named.join(", ")}${more > 0 ? `, and ${more} more` : ""}. \`lervo knowledge decisions\` shows the result.`;
}
