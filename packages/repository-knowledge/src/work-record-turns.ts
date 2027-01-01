import {
  LERVO,
  OWNER,
  partyKey,
  sameParty,
  type WorkAgent,
  type WorkHold,
  type WorkLedger,
  type WorkParty,
  type WorkRecord,
} from "./work-record.js";
import { waitingFor, partyGone, partiesWaitingAbove, openRecords } from "./work-record-links.js";
import { leavingTakes, openReviews, shownResults } from "./work-record-shown.js";
import { unapprovedBy, type WorkLanded } from "./work-record-approval.js";
import { callWaiting, moveUp, WorkDraft, type WorkMove } from "./work-record-draft.js";
import { ownerStopped } from "./work-record-owner-acts.js";
import { answeredMessageCalls, toldCallEvents, type WorkToldCall } from "./work-record-told.js";
import { heldWait, waitAtTurnEnd } from "./work-record-waits.js";
import { noteShown, recordWait, seenAsIs, type OnMain } from "./work-record-wait-of.js";

/**
 * ADR-0700: what a turn's end and a party that is gone do to records; what the owner's message and
 * stop do is in work-record-owner-acts.ts.
 */
export type WorkTurnEnding =
  | { readonly kind: "normal" | "failed" | "interrupted" | "cut_off" }
  /** The owner pressed stop. */
  | { readonly kind: "stopped" }
  /** The provider's usage limit; `until` is the reset time it named, if it named one. */
  | { readonly kind: "limited"; readonly until: string | null };

export interface WorkTurnEnd {
  readonly agent: WorkAgent;
  /** The record the turn was for. */
  readonly itemId: string;
  /** The results the turn was shown, at the revision it was shown, at its start or at a tool call. */
  readonly shown: readonly { readonly itemId: string; readonly revision: number }[];
  /**
   * The calls the turn was told at a tool call while it ran (ADR-0700), recorded as called before
   * the end is judged ({@link toldCallEvents}).
   */
  readonly told?: readonly WorkToldCall[];
  /**
   * The owner's messages that joined the turn and that its agent read before it said its last words,
   * by their numbers. A turn that ended normally answered them, so their calls are taken as told in
   * it (ADR-1085).
   */
  readonly answered?: readonly string[];
  readonly ending: WorkTurnEnding;
  /**
   * The agent made a commit of its own that changes files, not a merge; null when the CLI could
   * not read its commits, so rule 2 says that, not "brought nothing", when it sends the work up
   * (pli_16a8adf0).
   */
  readonly changedFiles: boolean | null;
  /** What the merge commits of the results it was shown landed, as Git says. */
  readonly landed?: WorkLanded;
  /**
   * When the end arrived, for an end that waited for what the turn left running and is judged now
   * because that work ended (work-record-waits.ts).
   */
  readonly heldSince?: string | null;
  /**
   * The commits of the results it was shown, and of its record's, that Git says the default branch
   * holds; absent when the CLI read none (ADR-0737).
   */
  readonly onMain?: OnMain;
  /**
   * The provider whose account answered the turn, when the caller knows it. On one host each
   * provider runs under one account, so its usage limit is that account's (ADR-0694).
   */
  readonly provider?: string;
}

/** A turn's end without the record it was for, which a turn for none lacks. */
type EndJudged = Omit<WorkTurnEnd, "itemId">;

/** Closes the results a normally ended turn was shown and did not send back. */
function accept(draft: WorkDraft, end: EndJudged, ownId: string | null): void {
  const own =
    ownId === null ? [] : [{ itemId: ownId, revision: draft.ledger.called.get(ownId) ?? 0 }];
  // What the turn was about comes first: closing its reviews would change it.
  for (const { itemId, revision } of [...own, ...end.shown]) {
    const item = draft.ledger.records.get(itemId);
    if (item?.state !== "open" || item.result === null || item.revision !== revision) continue;
    if (!sameParty(item.with, end.agent)) continue;
    // Its requester would not have it, so silence of whoever it went up to does not accept it.
    if (!leavingTakes(item)) continue;
    if (unapprovedBy(draft.ledger, item, item.result.commit, end.landed).length > 0) continue;
    const closed = draft.change(itemId, "closed", { state: "done" });
    callWaiting(draft, closed, { itemId: ownId, agent: end.agent }, "taken");
  }
}

/**
 * A turn answered normally on a provider account, so that account's usage limit no longer stops
 * anyone: every limited hold on it ends now, in any conversation and of any agent, before the reset
 * time the limit named. The named time is the provider's guess: on 2026-12-06 a weekly limit cleared
 * within a minute while two sessions stayed held for 15 hours (pli_ec61d6cb), and a held agent is
 * never called, so ending only the answering agent's holds left the others held to the named reset
 * (pli_21d535cb). A hold recorded before holds named their provider ends on any provider's answer.
 * Without a provider, only the answering agent's holds end. An answer that only looks normal
 * because it was recorded late, or one of another account, is harmless: the next call meets the
 * limit and holds again.
 */
function limitCleared(draft: WorkDraft, end: WorkTurnEnd): void {
  const sameAccount = (hold: WorkHold): boolean =>
    hold.agentId === end.agent.agentId ||
    (end.provider !== undefined && (hold.provider ?? end.provider) === end.provider);
  for (const hold of draft.ledger.holds.values()) {
    if (hold.reason !== "limited" || !sameAccount(hold)) continue;
    draft.add({
      type: "plan.work.held",
      payload: { agentId: hold.agentId, workspaceId: hold.workspaceId, reason: null, until: null },
    });
  }
}

/**
 * ADR-1085: the turn that met the limit had handed its record a wait after the call it was for, so
 * the wait answers that call and its end calls the worker, as after a normal end. Not for the
 * owner's record or the owner's words, which the turn may not have answered yet, nor while results
 * under the record are still to be taken: those are given again.
 */
function restsOnHandedWait(ledger: WorkLedger, record: WorkRecord): boolean {
  if (record.requester.kind === "owner" || record.urgent) return false;
  const wait = heldWait(ledger, record.itemId);
  if (wait === null || wait.on === null || wait.revision < record.callRevision) return false;
  return shownResults(ledger, record).length === 0;
}

function limited(draft: WorkDraft, end: WorkTurnEnd, until: string | null): void {
  const { agent, itemId, provider } = end;
  // Only the owner's word ends the owner's stop.
  if (draft.ledger.holds.get(partyKey(agent))?.reason === "stopped") return;
  const { agentId, workspaceId } = agent;
  draft.add({
    type: "plan.work.held",
    payload: {
      agentId,
      workspaceId,
      reason: "limited",
      until,
      ...(provider === undefined ? {} : { provider }),
    },
  });
  const record = draft.ledger.records.get(itemId);
  if (record?.state !== "open" || !sameParty(record.with, agent)) return;
  if (!restsOnHandedWait(draft.ledger, record)) draft.change(record.itemId, "limited", {}, true);
}

/** A turn ended: results it accepted close, and work it did not move follows rule 2. */
export function endWorkTurn(ledger: WorkLedger, end: WorkTurnEnd): WorkMove {
  if (end.ending.kind === "stopped") return ownerStopped(ledger, end.agent);
  const draft = new WorkDraft(ledger, end.agent);
  if (partyGone(ledger, end.agent)) return draft.move(end.itemId);
  if (end.ending.kind === "limited") {
    limited(draft, end, end.ending.until);
    return draft.move(end.itemId);
  }
  if (end.ending.kind === "normal") limitCleared(draft, end);
  // The owner's words may not have reached it: it is shown to the owner, and not called again.
  const missed = ledger.undelivered.get(end.itemId);
  if (
    end.ending.kind === "cut_off" &&
    missed?.final === true &&
    missed.revision === ledger.records.get(end.itemId)?.revision
  )
    return draft.move(end.itemId);
  judgeTurn(draft, end, end.itemId);
  return draft.move(end.itemId);
}

/**
 * A turn that was for no record ended, such as one the owner began in the terminal: the calls it was
 * told at its tool calls are recorded and judged as {@link endWorkTurn} records and judges them, so
 * none of them is called again after it (Bora, #1714). One that the owner stopped or that met a usage
 * limit records none of them, as a turn for a record does not, and each is called again after it.
 */
export function endToldCalls(ledger: WorkLedger, end: Omit<EndJudged, "shown">): WorkMove {
  const draft = new WorkDraft(ledger, end.agent);
  const { kind } = end.ending;
  if (!partyGone(ledger, end.agent) && kind !== "stopped" && kind !== "limited")
    judgeTurn(draft, { ...end, shown: [] }, null);
  return draft.move(end.agent.workspaceId);
}

/**
 * ADR-0700: a call told at one of the turn's tool calls was called in the turn and shown to it, with
 * the results its text showed, and rule 2 judges its record as the record the turn was for. So is one
 * of the turn's own record that brought a result while it ran (pli_7c7f2b7e). A turn
 * whose end judges nothing, stopped, limited, or cut off before the owner's words reached it, records
 * none of them, so each is called again after it.
 */
function judgeTurn(draft: WorkDraft, end: EndJudged, ownId: string | null): void {
  const told = end.told ?? [];
  for (const event of toldCallEvents(draft.ledger, told)) draft.add(event);
  const answered =
    end.ending.kind === "normal"
      ? answeredMessageCalls(draft.ledger, end.agent, end.answered ?? [])
      : [];
  for (const call of answered) draft.add({ type: "plan.work.called", payload: call });
  const judged: EndJudged = {
    ...end,
    shown: [
      ...end.shown,
      // The turn's own record is judged as such; a call of it told here adds the results it showed.
      ...told.flatMap(({ itemId, revision, shown }) =>
        itemId === ownId ? shown : [{ itemId, revision }, ...shown],
      ),
      ...answered,
    ],
  };
  if (end.ending.kind === "normal") accept(draft, judged, ownId);
  const onMain = end.onMain ?? null;
  noteShown(draft, judged.shown, end.agent, onMain);
  const own = ownId === null ? [] : [ownId];
  const calls = [...told, ...answered].map((call) => call.itemId);
  for (const itemId of new Set([...own, ...calls])) settle(draft, judged, itemId, onMain);
}

/** Rule 2 for one record the ended turn was for, unless its holder moved it or it waits. */
function settle(draft: WorkDraft, end: EndJudged, itemId: string, onMain: OnMain): void {
  const normal = end.ending.kind === "normal";
  let record = draft.ledger.records.get(itemId);
  if (record?.state !== "open" || !sameParty(record.with, end.agent)) return;
  // A result the turn was not shown came while it ran, or the turn was for the owner's words, which
  // show none. It is shown in a turn of its own now, also while other work under the record is open,
  // unless an earlier turn of its holder was shown it at this revision (ADR-0737).
  const shown = new Set(end.shown.map((item) => `${item.itemId}@${item.revision}`));
  const unseen = (item: WorkRecord) =>
    !shown.has(`${item.itemId}@${item.revision}`) &&
    !seenAsIs(draft.ledger, item, end.agent, onMain);
  if (shownResults(draft.ledger, record).some(unseen)) {
    draft.change(record.itemId, "ready", { urgent: true }, true);
    return;
  }
  const byWorker = sameParty(record.worker, end.agent);
  const brought = end.changedFiles === true && byWorker;
  // Its worker ended normally and nobody could read what it committed: it may have brought the work.
  const unread = end.changedFiles === null && byWorker && normal;
  if (record.urgent) record = draft.change(record.itemId, "ready", { urgent: false });
  if (brought && (record.again || record.askedOf.length > 0 || record.handedBy.length > 0))
    record = draft.change(record.itemId, "ready", { again: false, askedOf: [], handedBy: [] });
  if (byWorker && waitingFor(draft.ledger, record).length > 0) return;
  if (record.result !== null && openReviews(draft.ledger, record.itemId).length > 0) return;
  // Its result waits for a review its holder must open, or for its approved commit to land: rule 2
  // does not read that as stopped work (ADR-0737).
  const wait = recordWait(draft.ledger, record, onMain);
  if (wait === "approval" || wait === "landing" || (wait === "record" && byWorker)) return;
  // Something came in while the turn ran, and its call is still to be delivered.
  if (record.callRevision > (draft.ledger.called.get(record.itemId) ?? 0)) return;
  const waited = waitAtTurnEnd(draft, record.itemId, {
    agent: end.agent,
    normal,
    heldSince: end.heldSince ?? null,
  });
  if (waited) return;
  if (!record.again && (byWorker || !normal))
    draft.change(record.itemId, "again", { again: !brought }, true);
  // An end that brought nothing, on work its worker was already called to again, goes up. One nobody
  // could read goes up too, so the work never rests with a worker nothing calls, but its requester
  // reads why: that this end could not be read, never more, since the earlier end may have been read
  // or the call again may have come from a wait that ran out (pli_16a8adf0, Orin pli_b3d62b3b).
  else moveUp(draft, record, end.agent, unread ? "unread" : "up");
}

/** The party is gone: it is given nothing, and has no next turn to be told in and no turn to end. */
function noteGone(draft: WorkDraft, party: WorkAgent): void {
  const { agentId, workspaceId } = party;
  const { unbacked, reached } = draft.ledger;
  const key = partyKey(party);
  draft.add({
    type: "plan.work.held",
    payload: { agentId, workspaceId, reason: "gone", until: null },
  });
  if (unbacked.has(key) || reached.has(key))
    draft.add({
      type: "plan.work.unbacked",
      payload: { agentId, workspaceId, named: [], itemId: null, providerSessionDigest: null },
    });
}

/**
 * ADR-0879: a finished conversation closed while records of it wait for the owner. Each goes on
 * with the same agent in the conversation above, in the same write, so the owner's answer reaches an
 * agent that is there. What a record waits for, and whose move it is, do not change. A call that was
 * still to come goes to where the record is now, and the owner's delegate is called once more on
 * what the owner holds, since its revision is new (ADR-0768).
 */
export function continueParty(
  ledger: WorkLedger,
  input: { readonly party: WorkAgent; readonly to: WorkAgent },
): WorkMove {
  const draft = new WorkDraft(ledger, LERVO);
  noteGone(draft, input.party);
  const moved = <T extends WorkParty>(party: T): T | WorkAgent =>
    sameParty(party, input.party) ? input.to : party;
  for (const item of openRecords(ledger)) {
    const { requester, worker } = item;
    const named = [requester, worker, item.with, ...item.askedOf, ...item.handedBy];
    if (!named.some((party) => sameParty(party, input.party))) continue;
    draft.change(item.itemId, "gone", {
      requester: moved(requester),
      worker: moved(worker),
      with: moved(item.with),
      askedOf: item.askedOf.map(moved),
      handedBy: item.handedBy.map(moved),
    });
  }
  return draft.move(input.party.workspaceId);
}

/**
 * A conversation was removed or an agent retired: its records move in the same write. Lervo picks
 * where each goes by the rules, so the moves are by Lervo: an heir called here is not called by an
 * owner's message (pli_28645ebe).
 */
export function retireParty(
  ledger: WorkLedger,
  input: { readonly party: WorkAgent; readonly lead: WorkAgent },
): WorkMove {
  const draft = new WorkDraft(ledger, LERVO);
  noteGone(draft, input.party);
  const heir: WorkParty = partyGone(draft.ledger, input.lead) ? OWNER : input.lead;
  const records = openRecords(ledger);
  for (const item of records) {
    if (!sameParty(item.requester, input.party)) continue;
    const held = sameParty(item.with, input.party);
    draft.change(
      item.itemId,
      "gone",
      { requester: heir, with: held ? heir : item.with },
      held && heir.kind === "agent",
    );
  }
  for (const { itemId } of records) {
    const item = draft.ledger.records.get(itemId)!;
    if (!sameParty(item.with, input.party)) continue;
    const to = partiesWaitingAbove(draft.ledger, item)[0] ?? OWNER;
    draft.change(itemId, "gone", { with: to, again: false }, to.kind === "agent");
  }
  return draft.move(input.party.workspaceId);
}
