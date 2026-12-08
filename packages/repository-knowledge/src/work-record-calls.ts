import {
  partyKey,
  sameParty,
  type WorkAgent,
  type WorkHold,
  type WorkLedger,
  type WorkRecord,
} from "./work-record.js";
import { waitingFor } from "./work-record-links.js";
import {
  openReviews,
  shownResults,
  shownWithParent,
  shownWithReviewed,
} from "./work-record-shown.js";
import { heldWait } from "./work-record-waits.js";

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

/**
 * pli_92c3e805: the worker's own change called it, and it then handed the record a wait (ADR-0730)
 * at that revision or later. The wait answers that call, and the wait's end calls the worker. Only
 * the last change's author is known, so a call an earlier change made is still delivered. A result
 * of the work under the record calls nobody itself and is shown with the record's turn, so it rides
 * on whatever call the record makes. Such a result is another party's news, since the worker's own
 * work closes when it ends and a result the worker takes leaves the turn; a call that shows one is
 * delivered (Bora, #1459).
 */
function answeredByHandedWait(ledger: WorkLedger, record: WorkRecord): boolean {
  const wait = heldWait(ledger, record.itemId);
  if (wait === null || wait.on === null || wait.revision < record.callRevision) return false;
  if (record.revision !== record.callRevision) return false;
  if (shownResults(ledger, record).length > 0) return false;
  const by = ledger.causedBy.get(record.itemId);
  return by !== undefined && sameParty(by, wait.agent);
}

/** Whether the record's pending call is the end of a wait its worker handed Lervo (ADR-0730). */
function handedWaitCall(ledger: WorkLedger, record: WorkRecord): boolean {
  const wait = ledger.waits.get(record.itemId);
  return wait !== undefined && wait.on !== null && wait.endedAt === record.callRevision;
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
  if (answeredByHandedWait(ledger, record)) return false;
  // Only its worker waits for what is under it; whoever it went up to decides now.
  if (!sameParty(record.with, record.worker) || record.urgent) return true;
  // The worker asked to be woken when the wait it handed Lervo ended, whatever else is open
  // (pli_d9c61bb4: four ends on 2026-12-07 woke nobody while a step under the record was open).
  if (handedWaitCall(ledger, record)) return true;
  return waitingFor(ledger, record).length === 0;
}

/**
 * Every call not delivered yet that may start now, the one due longest first: by the place of its
 * record's last change in the store's order. A delivered call is due again only after a change of
 * its record, which places it after every call already due. The work room starts one call for each
 * agent at a time, so a call waits at most for the calls of its agent that were due before it.
 * Until pli_aaea7272 the oldest record went first: on 2026-12-07 two of Noel's records from the day
 * before changed and were called again and again, and two records Yuna gave Noel at 08:12 and
 * 08:16 were never delivered in 40 minutes.
 */
export function pendingWorkCalls(ledger: WorkLedger, now: string): WorkCall[] {
  const placeOf = (record: WorkRecord) => ledger.changedOrder.get(record.itemId) ?? 0;
  return [...ledger.records.values()]
    .filter((record) => callable(ledger, record))
    .filter((record) => !holdInForce(ledger.holds.get(partyKey(record.with)), now))
    .sort(
      (left, right) =>
        placeOf(left) - placeOf(right) ||
        left.createdAt.localeCompare(right.createdAt) ||
        left.itemId.localeCompare(right.itemId),
    )
    .map((record) => ({
      itemId: record.itemId,
      revision: record.revision,
      agent: record.with as WorkAgent,
    }));
}
