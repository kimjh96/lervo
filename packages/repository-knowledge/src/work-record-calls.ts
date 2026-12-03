import {
  partyKey,
  sameParty,
  type WorkAgent,
  type WorkHold,
  type WorkLedger,
  type WorkRecord,
} from "./work-record.js";
import { waitingFor } from "./work-record-links.js";
import { openReviews, shownWithParent, shownWithReviewed } from "./work-record-shown.js";

/** ADR-0700: the turns the records ask for. Reading them changes nothing. */
export interface WorkCall {
  readonly itemId: string;
  /** The delivery's identity with the item: a revision is delivered once. */
  readonly revision: number;
  readonly agent: WorkAgent;
}

export function holdInForce(hold: WorkHold | undefined, now: string): boolean {
  if (hold === undefined) return false;
  // A stop, a limit with no named reset, and a party that is gone end only when the owner writes.
  return hold.until === null || Date.parse(now) < Date.parse(hold.until);
}

function callable(ledger: WorkLedger, record: WorkRecord): boolean {
  if (record.state !== "open" || record.with.kind !== "agent") return false;
  const missed = ledger.undelivered.get(record.itemId);
  if (missed?.final === true && missed.revision === record.revision) return false;
  if (record.result !== null)
    return (
      !shownWithParent(ledger, record) &&
      !shownWithReviewed(ledger, record) &&
      record.revision > (ledger.called.get(record.itemId) ?? 0) &&
      (record.urgent || openReviews(ledger, record.itemId).length === 0)
    );
  if (record.callRevision <= (ledger.called.get(record.itemId) ?? 0)) return false;
  // Only its worker waits for what is under it; whoever it went up to decides now.
  if (!sameParty(record.with, record.worker) || record.urgent) return true;
  return waitingFor(ledger, record).length === 0;
}

/** Every call not delivered yet that may start now, oldest record first. */
export function pendingWorkCalls(ledger: WorkLedger, now: string): WorkCall[] {
  return [...ledger.records.values()]
    .filter((record) => callable(ledger, record))
    .filter((record) => !holdInForce(ledger.holds.get(partyKey(record.with)), now))
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.itemId.localeCompare(right.itemId),
    )
    .map((record) => ({
      itemId: record.itemId,
      revision: record.revision,
      agent: record.with as WorkAgent,
    }));
}
