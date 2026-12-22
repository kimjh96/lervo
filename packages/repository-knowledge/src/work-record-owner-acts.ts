import {
  LERVO,
  OWNER,
  partyKey,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkRecord,
} from "./work-record.js";
import { childrenOf, partyGone, openRecords } from "./work-record-links.js";
import { FRESH, WorkDraft, type WorkMove } from "./work-record-draft.js";

/** ADR-0700: what the owner's message, its return, and the owner's stop do to records. */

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
  const root = openRecords(draft.ledger).find(
    (item) => item.requester.kind === "owner" && sameParty(item.worker, input.agent),
  );
  if (root !== undefined && stoppedSince) {
    draft.change(root.itemId, "added", { origin: input.itemId }, false, message);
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
        origin: input.itemId,
      },
      message,
    );
  else
    draft.change(
      root.itemId,
      "added",
      { ...asNew, with: input.agent, urgent: !input.startsTurn, origin: input.itemId },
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
  const made = ledger.messages.get(messageId);
  const record = made === undefined ? undefined : ledger.records.get(made.itemId);
  return markUnknown(ledger, messageId, record?.revision === made?.revision ? record : undefined);
}

/**
 * The agent's transcript shows it never read the owner's message before its process ended. A change
 * since by that agent is no sign it had it: the end of the turn the message joined gives its record
 * again (pli_bd37dd56). Its record is called by nothing while it stays with that agent and nobody
 * else changed it after the message. One handed to another party is that party's to work, and a
 * change another party made since, such as a result, calls the agent apart from the message: its
 * call stays (pli_2bfc883a).
 */
export function ownerMessageUnread(
  ledger: WorkLedger,
  messageId: string,
  agent: WorkAgent,
): WorkMove {
  const made = ledger.messages.get(messageId);
  const record = made === undefined ? undefined : ledger.records.get(made.itemId);
  const onlyItsOwn =
    record !== undefined &&
    sameParty(record.with, agent) &&
    ledger.notByWorker.get(record.itemId) === made?.revision;
  return markUnknown(ledger, messageId, onlyItsOwn ? record : undefined);
}

/** Marks the open record's current revision called by nothing, once. */
function markUnknown(
  ledger: WorkLedger,
  messageId: string,
  record: WorkRecord | undefined,
): WorkMove {
  // Lervo found it unsure. Its only event, `plan.work.undelivered`, carries no party; the draft's
  // party would reach only a change this move does not make (pli_28645ebe).
  const draft = new WorkDraft(ledger, LERVO);
  if (record?.state !== "open") return draft.move(messageId);
  const { itemId, revision } = record;
  const missed = ledger.undelivered.get(itemId);
  if (missed?.revision !== revision || !missed.final)
    draft.add({ type: "plan.work.undelivered", payload: { itemId, revision, code: "unknown" } });
  return draft.move(itemId);
}

/** Everything whose move is this agent's here waits for the owner, stopped. */
function leaveToOwner(draft: WorkDraft, agent: WorkAgent): void {
  for (const item of openRecords(draft.ledger))
    if (sameParty(item.with, agent))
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
