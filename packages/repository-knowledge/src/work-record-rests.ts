import { agentCallBlock } from "./work-record-calls.js";
import { waitingFor } from "./work-record-links.js";
import { shownWithParent } from "./work-record-shown.js";
import { heldWait } from "./work-record-waits.js";
import { sameParty, type WorkLedger, type WorkRecord } from "./work-record.js";

/**
 * ADR-0879: whether nothing but the owner's word can move the record. The owner holds it, or its
 * worker waits, through any number of records, only for ones the owner holds, or it is a result
 * that is shown with such a record. A record an agent can still move, a call not delivered yet, and
 * a wait its worker handed Lervo all bring an agent back, so none of them rests. Neither does work
 * the owner stopped: only the agent that was stopped may take it up again, where it was stopped.
 */
export function restsWithOwner(ledger: WorkLedger, record: WorkRecord): boolean {
  return rests(ledger, record, new Set());
}

function rests(ledger: WorkLedger, record: WorkRecord, above: ReadonlySet<string>): boolean {
  if (record.stopped !== null || above.has(record.itemId)) return false;
  if (record.with.kind === "owner") return true;
  if (record.with.kind !== "agent" || agentCallBlock(ledger, record) === null) return false;
  if (heldWait(ledger, record.itemId) !== null) return false;
  const seen = new Set([...above, record.itemId]);
  if (record.result !== null) {
    if (record.parentId === null || !shownWithParent(ledger, record)) return false;
    return rests(ledger, ledger.records.get(record.parentId)!, seen);
  }
  // Whoever it went up to decides now, whatever is open under it.
  if (!sameParty(record.with, record.worker)) return false;
  const waits = waitingFor(ledger, record);
  return waits.length > 0 && waits.every((item) => rests(ledger, item, seen));
}
