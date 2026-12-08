import { unapprovedWords, heldReviews, type HoldingWord } from "./work-record-approval.js";
import type { WorkLedger, WorkRecord } from "./work-record.js";

/**
 * ADR-0777: whether every review of the work a pull request carries approves its head. A record is
 * carried when a commit of the pull request is its result, the commit it was sent back with, or one
 * a verdict of its reviews named. Each carried record is judged at the head with the same words a
 * result's close is judged with (`unapprovedWords`), so an approval of an earlier commit, such as
 * one before a later fix or a merge of the base, holds the merge until it is said again at the head.
 */
export interface UnapprovedHead {
  /** The carried record whose reviews hold the head. */
  readonly itemId: string;
  /** The reviews that hold it, as a refused close names them. */
  readonly reviews: readonly string[];
  readonly holding: readonly HoldingWord[];
}

/** The records with a review that name a commit in `commits`, in ledger order. */
function carriedRecords(ledger: WorkLedger, commits: ReadonlySet<string>): WorkRecord[] {
  const named = (commit: string | null | undefined) =>
    commit !== null && commit !== undefined && commits.has(commit);
  const reviewed = new Set<string>();
  const carried = new Set<string>();
  for (const record of ledger.records.values()) {
    if (record.reviews === null) continue;
    reviewed.add(record.reviews);
    if (record.verdicts.some(({ commit }) => named(commit))) carried.add(record.reviews);
  }
  for (const record of ledger.records.values())
    if (named(record.result?.commit) || named(record.sentBack?.commit)) carried.add(record.itemId);
  return [...carried]
    .filter((itemId) => reviewed.has(itemId))
    .flatMap((itemId) => {
      const record = ledger.records.get(itemId);
      return record === undefined ? [] : [record];
    });
}

/**
 * The carried records whose reviews do not approve `head`; none when the merge may run. A verdict
 * that names no commit approves only the result it spoke of, so it counts here only when that
 * result's commit is the head itself.
 */
export function unapprovedHead(
  ledger: WorkLedger,
  commits: ReadonlySet<string>,
  head: string,
): UnapprovedHead[] {
  return carriedRecords(ledger, commits).flatMap((record) => {
    const number =
      record.result?.commit === head ? (ledger.resultsGiven.get(record.itemId) ?? 0) : -1;
    const holding = unapprovedWords(ledger, record, head, undefined, number);
    return holding.length === 0
      ? []
      : [{ itemId: record.itemId, reviews: heldReviews(holding), holding }];
  });
}
