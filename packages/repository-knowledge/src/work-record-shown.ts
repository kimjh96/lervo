import { sameParty, type WorkLedger, type WorkRecord } from "./work-record.js";
import { openRecords, reviewsOf } from "./work-record-links.js";

/**
 * ADR-0700: what a turn for a record is shown of results, and which reviews are still open. The
 * results a turn is shown are the ones it accepts unless it sends them back.
 */

/**
 * Whether a turn that leaves this result takes it. A result its requester sent back, which then went
 * up by rule 2, is taken only by `lervo work done`: silence of whoever it went up to takes nothing.
 * The call says what this says, so a turn is never told that leaving takes it when it does not.
 */
export function leavingTakes(record: WorkRecord): boolean {
  return record.sentBack === null || sameParty(record.with, record.requester);
}

/** Whether the requester sees this result with the record it assigned the work under. */
export function shownWithParent(ledger: WorkLedger, record: WorkRecord): boolean {
  const parent = record.parentId === null ? undefined : ledger.records.get(record.parentId);
  return (
    parent?.state === "open" &&
    parent.result === null &&
    sameParty(parent.worker, record.with) &&
    sameParty(parent.with, record.with)
  );
}

/**
 * The results a turn for this record is shown, and accepts unless they are sent back: those of the
 * work under it or, for a turn about a result, its reviews and the results that came with it.
 */
export function shownResults(ledger: WorkLedger, record: WorkRecord): WorkRecord[] {
  const { itemId, parentId, result } = record;
  return openRecords(ledger).filter(
    (item) =>
      item.itemId !== itemId &&
      item.result !== null &&
      sameParty(item.with, record.with) &&
      (item.parentId === itemId ||
        (result !== null &&
          (item.reviews === itemId || (parentId !== null && item.parentId === parentId)))),
  );
}

/** Whether a review's result is shown with the result it reviews, so it calls nobody by itself. */
export function shownWithReviewed(ledger: WorkLedger, record: WorkRecord): boolean {
  const reviewed = record.reviews === null ? undefined : ledger.records.get(record.reviews);
  return (
    reviewed?.state === "open" &&
    reviewed.result !== null &&
    sameParty(reviewed.with, record.with) &&
    shownResults(ledger, reviewed).some(({ itemId }) => itemId === record.itemId)
  );
}

/** The reviews of a record that have no verdict yet. */
export function openReviews(ledger: WorkLedger, itemId: string): WorkRecord[] {
  return reviewsOf(ledger, itemId).filter((item) => item.state === "open" && item.result === null);
}
