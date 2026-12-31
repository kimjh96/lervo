import { inOneOrder } from "@lervo/name-order-contract";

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
import { waitingFor, waitsForOthers, openRecords } from "./work-record-links.js";
import {
  openReviews,
  shownResults,
  shownWithParent,
  shownWithReviewed,
} from "./work-record-shown.js";
import { calledByHandedWaitEnd, heldWait, waitEndUntold } from "./work-record-waits.js";

/** ADR-0700: the turns the records ask for. Reading them changes nothing. */
export interface WorkCall {
  readonly itemId: string;
  /** The delivery's identity with the item: a revision is delivered once. */
  readonly revision: number;
  /**
   * The revision whose change made the call (pli_85032d49). A later change that makes no call, such
   * as a hand of its parent, moves `revision` on and keeps this, so the call is the same one.
   */
  readonly made: number;
  readonly agent: WorkAgent;
}

/**
 * The revision whose change made the record's call: an open record an agent holds without a result
 * calls at its `callRevision`; a result, and a record the owner holds, call at every revision.
 */
function callMade(record: WorkRecord): number {
  return record.with.kind === "agent" && record.result === null
    ? record.callRevision
    : record.revision;
}

/**
 * When the change of the call's record that made the call was written (Orin, #1839): the record's
 * last change when that change made it, its start when its first revision made it, and else an
 * empty string, as the records keep only the last change's time and a later change made no call.
 */
export function callMadeAt(
  ledger: WorkLedger,
  { itemId, made }: Pick<WorkCall, "itemId" | "made">,
): string {
  const record = ledger.records.get(itemId);
  if (record === undefined) return "";
  if (record.revision === made) return ledger.changedAt.get(itemId) ?? record.createdAt;
  return made === 1 ? record.createdAt : "";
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

/**
 * Why a record makes no call now, as a name a log can carry (pli_85032d49). `not_open`: it ended or
 * was put aside. `final_miss`: its revision could not be delivered, finally. `called`: its call was
 * delivered. `shown_with_parent` and `shown_with_reviewed`: its result rides on another record's
 * call. `reviews_open`: its result waits for open reviews. `answered_by_wait`: a wait its worker
 * handed Lervo answers the call. `waiting`: its worker waits for work under it. `not_owner`: the
 * owner does not hold it for a delegate to act on. `own_work`: it is the delegate's own work.
 */
export type WorkCallBlock =
  | "not_open"
  | "final_miss"
  | "called"
  | "shown_with_parent"
  | "shown_with_reviewed"
  | "reviews_open"
  | "answered_by_wait"
  | "waiting"
  | "not_owner"
  | "own_work";

/** Why a record held by an agent makes no call to it now; null when it does. */
export function agentCallBlock(ledger: WorkLedger, record: WorkRecord): WorkCallBlock | null {
  if (record.state !== "open") return "not_open";
  const missed = ledger.undelivered.get(record.itemId);
  if (missed?.final === true && missed.revision === record.revision) return "final_miss";
  const called = ledger.called.get(record.itemId) ?? 0;
  if (record.result !== null) {
    if (shownWithParent(ledger, record)) return "shown_with_parent";
    if (shownWithReviewed(ledger, record)) return "shown_with_reviewed";
    if (record.revision <= called) return "called";
    return record.urgent || openReviews(ledger, record.itemId).length === 0 ? null : "reviews_open";
  }
  if (record.callRevision <= called) return "called";
  if (answeredByHandedWait(ledger, record)) return "answered_by_wait";
  // Only its worker waits for what is under it; whoever it went up to decides now. An urgent record
  // calls although its worker answered a wait's end: the owner's words or a problem may have come
  // before that end and be untold, and the ledger does not say whether they are (pli_496fcaef).
  if (!sameParty(record.with, record.worker) || record.urgent) return null;
  // The worker asked to be woken when the wait it handed Lervo ended, whatever else is open
  // (pli_d9c61bb4: four ends on 2026-12-07 woke nobody while a step under the record was open).
  if (calledByHandedWaitEnd(ledger, record)) return null;
  if (waitingFor(ledger, record).length === 0) return null;
  // Another party's result calls beside steps the worker holds itself. Two approvals of
  // 2026-12-29 stayed silent behind such a step until somebody else wrote (pli_e76f9a99).
  if (!waitsForOthers(ledger, record) && shownResults(ledger, record).length > 0) return null;
  // Its worker answered that end with `wait --for` (pli_4dd7024c), but another party's result that
  // rides on the call is news the answer did not know of, as for a handed wait (Bora, #1459).
  const answered = ledger.waits.get(record.itemId)?.answered === true;
  return answered && waitEndUntold(ledger, record) && shownResults(ledger, record).length > 0
    ? null
    : "waiting";
}

/**
 * Why a record the owner holds makes no call on the owner's delegate now, whoever that is; null when
 * it does (ADR-0768). Whoever moved it there, rule 2, a removed conversation, or an agent that asked
 * the owner, it is called once at each revision.
 */
function ownerCallBlock(ledger: WorkLedger, record: WorkRecord): WorkCallBlock | null {
  if (record.state !== "open") return "not_open";
  if (!delegateHolds(record, true)) return "not_owner";
  const missed = ledger.undelivered.get(record.itemId);
  if (missed?.final === true && missed.revision === record.revision) return "final_miss";
  return record.revision > (ledger.called.get(record.itemId) ?? 0) ? null : "called";
}

function ownerHoldsCall(ledger: WorkLedger, record: WorkRecord): boolean {
  return ownerCallBlock(ledger, record) === null;
}

/** The agent a record calls: its own, or the owner's delegate for one the owner holds. */
function calledAgent(record: WorkRecord, delegate: WorkAgent | null): WorkAgent | null {
  if (record.with.kind === "agent") return record.with;
  return record.with.kind === "owner" ? delegate : null;
}

/**
 * Why the record makes no call on `agent`, the one {@link calledAgent} names, now; null when it
 * does. Work of the delegate's own is never called on the owner's behalf: it never takes or sends
 * back its own result, and its turns already went by before the work came up.
 */
function callBlock(ledger: WorkLedger, record: WorkRecord, agent: WorkAgent): WorkCallBlock | null {
  if (record.with.kind === "agent") return agentCallBlock(ledger, record);
  if (record.worker.agentId === agent.agentId) return "own_work";
  return ownerCallBlock(ledger, record);
}

/**
 * Why a call a look found before is not among the calls pending now (pli_85032d49), by the same
 * decisions that list them, so a log can say why a call left the list. `gone`: its record is not
 * read. `called`: this revision was delivered. `changed`: a later change of its record made a new
 * call before this one was delivered; a change that makes no call keeps it. `moved`: the record calls
 * another agent or conversation, or nobody. `hold_<reason>`: a hold of the agent is in force. Else
 * the {@link WorkCallBlock} of its record. Null when the call is still pending.
 */
export type WorkCallAbsence =
  WorkCallBlock | "gone" | "changed" | "moved" | `hold_${WorkHold["reason"]}`;

export function whyNotCalled(
  ledger: WorkLedger,
  call: WorkCall,
  now: string,
  delegate: WorkAgent | null = null,
): WorkCallAbsence | null {
  const record = ledger.records.get(call.itemId);
  if (record === undefined) return "gone";
  // A call delivered before its record changed again was delivered, whatever came after.
  if ((ledger.called.get(call.itemId) ?? 0) >= call.revision) return "called";
  if (callMade(record) !== call.made) return "changed";
  if (record.state !== "open") return "not_open";
  const agent = calledAgent(record, delegate);
  if (agent === null || !sameParty(agent, call.agent)) return "moved";
  const block = callBlock(ledger, record, agent);
  if (block !== null) return block;
  const hold = ledger.holds.get(partyKey(agent));
  return hold !== undefined && holdInForce(hold, now) ? `hold_${hold.reason}` : null;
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
  return openRecords(ledger)
    .flatMap((record): { record: WorkRecord; agent: WorkAgent }[] => {
      const agent = calledAgent(record, delegate);
      return agent !== null && callBlock(ledger, record, agent) === null ? [{ record, agent }] : [];
    })
    .filter(({ agent }) => !holdInForce(ledger.holds.get(partyKey(agent)), now))
    .sort(
      ({ record: left }, { record: right }) =>
        forOwner(left) - forOwner(right) ||
        placeOf(left) - placeOf(right) ||
        inOneOrder(left.createdAt, right.createdAt) ||
        inOneOrder(left.itemId, right.itemId),
    )
    .map(({ record, agent }) => ({
      itemId: record.itemId,
      revision: record.revision,
      made: callMade(record),
      agent,
    }));
}

/**
 * Each record the owner holds that may call the owner's delegate, as `<item ID>@<revision>`, so the
 * CLI reads who that is only when one it has not judged yet comes. Its key changes with each change
 * of the record; work of the delegate's own keeps its key, so it never asks for the read again.
 */
export function ownerCallKeys(ledger: WorkLedger): string[] {
  return openRecords(ledger)
    .filter((record) => ownerHoldsCall(ledger, record))
    .map((record) => `${record.itemId}@${record.revision}`);
}
