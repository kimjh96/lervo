import {
  partyKey,
  sameParty,
  waitingFor,
  type WorkAgent,
  type WorkHold,
  type WorkLedger,
  type WorkRecord,
} from "./work-record.js";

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

/** Whether the requester sees this result with the record it assigned the work under. */
function shownWithParent(ledger: WorkLedger, record: WorkRecord): boolean {
  const parent = record.parentId === null ? undefined : ledger.records.get(record.parentId);
  return (
    parent?.state === "open" &&
    parent.result === null &&
    sameParty(parent.worker, record.with) &&
    sameParty(parent.with, record.with)
  );
}

function callable(ledger: WorkLedger, record: WorkRecord): boolean {
  if (record.state !== "open" || record.with.kind !== "agent") return false;
  const missed = ledger.undelivered.get(record.itemId);
  if (missed?.final === true && missed.revision === record.revision) return false;
  if (record.result !== null)
    return (
      !shownWithParent(ledger, record) && record.revision > (ledger.called.get(record.itemId) ?? 0)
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
