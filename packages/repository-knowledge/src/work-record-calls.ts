import {
  partyKey,
  sameAgent,
  sameParty,
  type WorkAgent,
  type WorkHold,
  type WorkLedger,
  type WorkRecord,
} from "./work-record.js";
import { delegateHolds } from "./work-record-for-owner.js";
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

/** Whether the record's pending call is the change that ended a wait on it, of any kind. */
function waitEndCall(ledger: WorkLedger, record: WorkRecord): boolean {
  return ledger.waits.get(record.itemId)?.endedAt === record.callRevision;
}

/**
 * Whether a running turn of the called agent already knows the change that made the call: a change
 * of the agent's own, but not the end of a wait. Lervo writes every wait's end apart from any turn,
 * though in the worker's name so that a new wait answers it (pli_92c3e805): a wait the agent handed
 * that ends, the core's own wait that runs out, and what its session started that ends. On
 * 2026-12-17 Noel's landed wait ended at 11:25Z while Noel's turns ran, was read as known, and
 * reached Noel only at 14:02Z (pli_a023dbaf).
 */
export function knownToCalledTurn(
  ledger: WorkLedger,
  call: Pick<WorkCall, "itemId" | "agent">,
): boolean {
  const by = ledger.causedBy.get(call.itemId);
  const record = ledger.records.get(call.itemId);
  if (by === undefined || record === undefined || !sameAgent(by, call.agent)) return false;
  return !waitEndCall(ledger, record);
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
 * Whether a record the owner holds has a call to make on the owner's delegate, whoever that is
 * (ADR-0768). Whoever moved it there, rule 2, a removed conversation, or an agent that asked the
 * owner, it is called once at each revision.
 */
function ownerHoldsCall(ledger: WorkLedger, record: WorkRecord): boolean {
  if (record.state !== "open" || !delegateHolds(record, true)) return false;
  const missed = ledger.undelivered.get(record.itemId);
  if (missed?.final === true && missed.revision === record.revision) return false;
  return record.revision > (ledger.called.get(record.itemId) ?? 0);
}

/**
 * Whether the delegate is called on a record the owner holds. Work of the delegate's own is left
 * out: it never takes or sends back its own result, and its turns already went by before the work
 * came up.
 */
function callsDelegate(ledger: WorkLedger, record: WorkRecord, delegate: WorkAgent): boolean {
  return record.worker.agentId !== delegate.agentId && ownerHoldsCall(ledger, record);
}

/**
 * Every call not delivered yet that may start now, the one due longest first: by the place of its
 * record's last change in the store's order. A delivered call is due again only after a change of
 * its record, which places it after every call already due. The work room starts one call for each
 * agent at a time, so a call waits at most for the calls of its agent that were due before it.
 * Until pli_aaea7272 the oldest record went first: on 2026-12-07 two of Noel's records from the day
 * before changed and were called again and again, and two records Yuna gave Noel at 08:12 and
 * 08:16 were never delivered in 40 minutes.
 *
 * With the owner's `delegate`, in the conversation it works in now, each record the owner holds
 * calls it too (ADR-0768). Those calls come after every call of the delegate's own work, so a list
 * the owner left waiting never holds back work given to the delegate.
 */
export function pendingWorkCalls(
  ledger: WorkLedger,
  now: string,
  delegate: WorkAgent | null = null,
): WorkCall[] {
  const placeOf = (record: WorkRecord) => ledger.changedOrder.get(record.itemId) ?? 0;
  const forOwner = (record: WorkRecord) => (record.with.kind === "owner" ? 1 : 0);
  return [...ledger.records.values()]
    .flatMap((record): { record: WorkRecord; agent: WorkAgent }[] => {
      if (callable(ledger, record)) return [{ record, agent: record.with as WorkAgent }];
      if (delegate !== null && callsDelegate(ledger, record, delegate))
        return [{ record, agent: delegate }];
      return [];
    })
    .filter(({ agent }) => !holdInForce(ledger.holds.get(partyKey(agent)), now))
    .sort(
      ({ record: left }, { record: right }) =>
        forOwner(left) - forOwner(right) ||
        placeOf(left) - placeOf(right) ||
        left.createdAt.localeCompare(right.createdAt) ||
        left.itemId.localeCompare(right.itemId),
    )
    .map(({ record, agent }) => ({ itemId: record.itemId, revision: record.revision, agent }));
}

/**
 * Each record the owner holds that may call the owner's delegate, as `<item ID>@<revision>`, so the
 * CLI reads who that is only when one it has not judged yet comes. Its key changes with each change
 * of the record; work of the delegate's own keeps its key, so it never asks for the read again.
 */
export function ownerCallKeys(ledger: WorkLedger): string[] {
  return [...ledger.records.values()]
    .filter((record) => ownerHoldsCall(ledger, record))
    .map((record) => `${record.itemId}@${record.revision}`);
}
