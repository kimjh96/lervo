// ADR-1127: the call a result wrote, once its worker took that result itself. It decides only whether
// the pending call still tells its worker anything.
import { linkedTo, workEnded } from "./work-record-links.js";
import { shownResults } from "./work-record-shown.js";
import { sameParty, type WorkLedger, type WorkRecord } from "./work-record.js";

/** Whether the record's worker still has a call to come and holds the record itself. */
function callToCome(ledger: WorkLedger, record: WorkRecord): boolean {
  return (
    record.state === "open" &&
    record.result === null &&
    sameParty(record.with, record.worker) &&
    record.callRevision > (ledger.called.get(record.itemId) ?? 0)
  );
}

/**
 * Whether the call to come brings only ends the worker made itself. A call also brings what no end
 * below the record is: words, an answer, a problem, the end of a wait, or a push that landed. It
 * brings a result still to be taken, and an end somebody else made since the last call, which is also
 * the result of work it waits for that another agent takes.
 */
export function bringsOnlyOwnEnds(ledger: WorkLedger, record: WorkRecord): boolean {
  if (!callToCome(ledger, record)) return false;
  const { itemId, worker } = record;
  const called = ledger.called.get(itemId) ?? 0;
  const others = [
    ledger.otherCallRevision.get(itemId),
    ledger.waits.get(itemId)?.endedAt,
    ledger.pushed.get(itemId)?.landed?.revision,
  ];
  if (others.some((revision) => (revision ?? 0) > called)) return false;
  if (shownResults(ledger, record).length > 0) return false;
  const told = ledger.calledPlace.get(itemId)?.place ?? 0;
  return linkedTo(ledger, record).every((item) => {
    const untold = (ledger.changedOrder.get(item.itemId) ?? 0) > told;
    const by = ledger.causedBy.get(item.itemId);
    return !workEnded(item) || !untold || (by !== undefined && sameParty(by, worker));
  });
}
