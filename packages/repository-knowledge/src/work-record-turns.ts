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
import { childrenOf, waitingFor, partyGone, partiesWaitingAbove } from "./work-record-links.js";
import { leavingTakes, openReviews, shownResults } from "./work-record-shown.js";
import { unapprovedBy, type WorkLanded } from "./work-record-approval.js";
import { callWaiting, FRESH, moveUp, WorkDraft, type WorkMove } from "./work-record-draft.js";
import { waitAtTurnEnd } from "./work-record-waits.js";
import { noteShown, recordWait, seenAsIs, type OnMain } from "./work-record-wait-of.js";

/** ADR-0700: what the owner's message, a turn's end, and a party that is gone do to records. */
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
  /** The results the turn was shown, at the revision it was shown. */
  readonly shown: readonly { readonly itemId: string; readonly revision: number }[];
  readonly ending: WorkTurnEnding;
  /** The agent made a commit of its own that changes files, not a merge. */
  readonly changedFiles: boolean;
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

/**
 * The owner's message starts a record, or joins the one open in that conversation (rule 1). It is
 * recorded once, by its `itemId`. One that is recorded late changes nothing the owner did after it,
 * which `later` says by order, never by a clock: a later message stands for it, and a stop holds.
 */
export function ownerWrote(
  ledger: WorkLedger,
  input: {
    readonly agent: WorkAgent;
    readonly itemId: string;
    readonly title: string;
    /**
     * The message starts a turn of its own. One that reaches a turn running for another record does
     * not: that turn's end judges the other record, so this one's call is still to come.
     */
    readonly startsTurn: boolean;
    readonly now: string;
    /** What the owner did there after it, when it is recorded late. */
    readonly later?: "message" | "stop";
    /** It is recorded late: a stop that could not be put in order is taken to be after it. */
    readonly left?: true;
    /** The agent was retired: it is gone for good, and gets no record. */
    readonly retired?: boolean;
  },
): WorkMove {
  // The owner's own message: its change is the owner's, which `startedByOwner` reads.
  const draft = new WorkDraft(ledger, OWNER);
  const { agentId, workspaceId } = input.agent;
  const key = partyKey(input.agent);
  const message = { id: input.itemId };
  const recorded = ledger.messages.get(input.itemId);
  if (recorded !== undefined) {
    const record = ledger.records.get(recorded.itemId)!;
    // Told of again, as to a core that started meanwhile: its agent gets it now. What a core before
    // left is only recorded, never called again: whether its agent got it is judged apart.
    const again =
      record.state === "open" &&
      sameParty(record.with, input.agent) &&
      record.revision === recorded.revision &&
      input.later === undefined &&
      input.left !== true;
    const called = ledger.called.get(record.itemId) ?? 0;
    if (again && input.startsTurn && called < recorded.revision)
      draft.add({ type: "plan.work.called", payload: recorded });
    return draft.move(recorded.itemId);
  }
  if (input.later === "message") return draft.move(input.itemId);
  // A limit with a reset time is still there; the owner's word ends every other hold.
  const hold = ledger.holds.get(key);
  if (hold?.reason === "gone" && input.retired === true) return draft.move(input.itemId);
  const stoppedSince = input.later === "stop" || (input.left === true && hold?.unordered === true);
  if (hold !== undefined && hold.until === null && !stoppedSince) {
    // What came for a stopped agent meanwhile waits for the owner too, and starts no turn now.
    if (hold.reason === "stopped") leaveToOwner(draft, input.agent);
    draft.add({
      type: "plan.work.held",
      payload: { agentId, workspaceId, reason: null, until: null },
    });
  }
  const asNew = { ...FRESH, question: false, stopped: null };
  const root = [...draft.ledger.records.values()].find(
    (item) =>
      item.state === "open" &&
      item.requester.kind === "owner" &&
      sameParty(item.worker, input.agent),
  );
  if (root !== undefined && stoppedSince) {
    draft.change(root.itemId, "added", {}, false, message);
    return draft.move(root.itemId);
  }
  if (root === undefined)
    draft.create(
      {
        ...asNew,
        itemId: input.itemId,
        title: input.title,
        doneWhen: "The owner's message is answered and what it asks for is done.",
        requester: OWNER,
        worker: input.agent,
        with: stoppedSince ? OWNER : input.agent,
        ...(stoppedSince ? { stopped: input.agent } : {}),
        parentId: null,
        after: [],
        state: "open",
        result: null,
        urgent: false,
        reviews: null,
        verdicts: [],
        createdAt: input.now,
      },
      message,
    );
  else
    draft.change(
      root.itemId,
      "added",
      { ...asNew, with: input.agent, urgent: !input.startsTurn },
      true,
      message,
    );
  const itemId = root?.itemId ?? input.itemId;
  if (input.startsTurn && !stoppedSince) {
    const { revision } = draft.ledger.records.get(itemId)!;
    draft.add({ type: "plan.work.called", payload: { itemId, revision } });
  }
  return draft.move(itemId);
}

/**
 * No agent got the owner's message, and the app gave its words back. What it alone made is taken
 * back; a record it joined stays, is called by nothing, and is in the owner's list.
 */
export function ownerTookBack(ledger: WorkLedger, messageId: string): WorkMove {
  // Lervo takes it back because no agent got it; the owner did nothing (pli_28645ebe).
  const draft = new WorkDraft(ledger, LERVO);
  const made = ledger.messages.get(messageId);
  const record = made === undefined ? undefined : ledger.records.get(made.itemId);
  if (made === undefined || record?.state !== "open") return draft.move(messageId);
  const { itemId, revision } = record;
  // The owner's stop is the one change that says nothing of whether the agent got it.
  const untouched = revision === made.revision + (record.stopped === null ? 0 : 1);
  if (childrenOf(ledger, itemId).length > 0) return draft.move(itemId);
  if (untouched && made.revision === 1) draft.change(itemId, "dropped", { state: "cancelled" });
  else if (revision === made.revision)
    draft.add({
      type: "plan.work.undelivered",
      payload: { itemId, revision, code: "message_returned" },
    });
  return draft.move(itemId);
}

/**
 * No agent is known to have got the owner's message: its record is called by nothing. A record that
 * changed since was worked on, so its agent had it; one already marked final for this revision, as a
 * core before this one did when it found the message unsure, gets no second mark (pli_9f7f2dc2).
 */
export function ownerMessageUnsure(ledger: WorkLedger, messageId: string): WorkMove {
  // Lervo found it unsure. Its only event, `plan.work.undelivered`, carries no party; the draft's
  // party would reach only a change this move does not make (pli_28645ebe).
  const draft = new WorkDraft(ledger, LERVO);
  const made = ledger.messages.get(messageId);
  const record = made === undefined ? undefined : ledger.records.get(made.itemId);
  if (record?.state !== "open" || record.revision !== made!.revision) return draft.move(messageId);
  const { itemId, revision } = record;
  const missed = ledger.undelivered.get(itemId);
  if (missed?.revision !== revision || !missed.final)
    draft.add({ type: "plan.work.undelivered", payload: { itemId, revision, code: "unknown" } });
  return draft.move(itemId);
}

/** Everything whose move is this agent's here waits for the owner, stopped. */
function leaveToOwner(draft: WorkDraft, agent: WorkAgent): void {
  for (const item of draft.ledger.records.values())
    if (item.state === "open" && sameParty(item.with, agent))
      draft.change(item.itemId, "stopped", { with: OWNER, stopped: agent, urgent: false });
}

/** The owner pressed stop, with or without a turn running. */
export function ownerStopped(ledger: WorkLedger, agent: WorkAgent, ordered = true): WorkMove {
  // The owner pressed stop: what it moves is the owner's change.
  const draft = new WorkDraft(ledger, OWNER);
  // An agent that is gone stays gone, and has nothing to stop.
  if (partyGone(ledger, agent)) return draft.move(agent.workspaceId);
  const { agentId, workspaceId } = agent;
  draft.add({
    type: "plan.work.held",
    payload: {
      agentId,
      workspaceId,
      reason: "stopped",
      until: null,
      ...(ordered ? {} : { unordered: true as const }),
    },
  });
  leaveToOwner(draft, agent);
  return draft.move(agent.workspaceId);
}

/** Closes the results a normally ended turn was shown and did not send back. */
function accept(draft: WorkDraft, end: WorkTurnEnd): void {
  const own = { itemId: end.itemId, revision: draft.ledger.called.get(end.itemId) ?? 0 };
  // What the turn was about comes first: closing its reviews would change it.
  for (const { itemId, revision } of [own, ...end.shown]) {
    const item = draft.ledger.records.get(itemId);
    if (item?.state !== "open" || item.result === null || item.revision !== revision) continue;
    if (!sameParty(item.with, end.agent)) continue;
    // Its requester would not have it, so silence of whoever it went up to does not accept it.
    if (!leavingTakes(item)) continue;
    if (unapprovedBy(draft.ledger, item, item.result.commit, end.landed).length > 0) continue;
    callWaiting(draft, draft.change(itemId, "closed", { state: "done" }), end);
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
  if (record?.state === "open" && sameParty(record.with, agent))
    draft.change(record.itemId, "limited", {}, true);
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
  const normal = end.ending.kind === "normal";
  if (normal) accept(draft, end);
  const onMain = end.onMain ?? null;
  noteShown(draft, end.shown, end.agent, onMain);
  let record = draft.ledger.records.get(end.itemId);
  if (record?.state !== "open" || !sameParty(record.with, end.agent)) return draft.move(end.itemId);
  // A result the turn was not shown came while it ran, or the turn was for the owner's words, which
  // show none. It is shown in a turn of its own now, also while other work under the record is open,
  // unless an earlier turn of its holder was shown it at this revision (ADR-0737).
  const shown = new Set(end.shown.map(({ itemId, revision }) => `${itemId}@${revision}`));
  const unseen = (item: WorkRecord) =>
    !shown.has(`${item.itemId}@${item.revision}`) &&
    !seenAsIs(draft.ledger, item, end.agent, onMain);
  if (shownResults(draft.ledger, record).some(unseen)) {
    draft.change(record.itemId, "ready", { urgent: true }, true);
    return draft.move(end.itemId);
  }
  const byWorker = sameParty(record.worker, end.agent);
  const brought = end.changedFiles && byWorker;
  if (record.urgent) record = draft.change(record.itemId, "ready", { urgent: false });
  if (brought && (record.again || record.askedOf.length > 0 || record.handedBy.length > 0))
    record = draft.change(record.itemId, "ready", { again: false, askedOf: [], handedBy: [] });
  if (byWorker && waitingFor(draft.ledger, record).length > 0) return draft.move(end.itemId);
  if (record.result !== null && openReviews(draft.ledger, record.itemId).length > 0)
    return draft.move(end.itemId);
  // Its result waits for a review its holder must open, or for its approved commit to land: rule 2
  // does not read that as stopped work (ADR-0737).
  const wait = recordWait(draft.ledger, record, onMain);
  if (wait === "approval" || wait === "landing" || (wait === "record" && byWorker))
    return draft.move(end.itemId);
  // Something came in while the turn ran, and its call is still to be delivered.
  if (record.callRevision > (draft.ledger.called.get(record.itemId) ?? 0))
    return draft.move(end.itemId);
  const waited = waitAtTurnEnd(draft, record.itemId, {
    agent: end.agent,
    normal,
    heldSince: end.heldSince ?? null,
  });
  if (waited) return draft.move(end.itemId);
  if (!record.again && (byWorker || !normal))
    draft.change(record.itemId, "again", { again: !brought }, true);
  else moveUp(draft, record, end.agent);
  return draft.move(end.itemId);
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
  const { agentId, workspaceId } = input.party;
  draft.add({
    type: "plan.work.held",
    payload: { agentId, workspaceId, reason: "gone", until: null },
  });
  // A party that is gone has no next turn to be told in, and no turn to end.
  const key = partyKey(input.party);
  if (ledger.unbacked.has(key) || ledger.reached.has(key))
    draft.add({
      type: "plan.work.unbacked",
      payload: { agentId, workspaceId, named: [], itemId: null, providerSessionDigest: null },
    });
  const heir: WorkParty = partyGone(draft.ledger, input.lead) ? OWNER : input.lead;
  const records = [...ledger.records.values()].filter((item) => item.state === "open");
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
