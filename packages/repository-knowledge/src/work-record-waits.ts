import {
  sameParty,
  withWorker,
  type WorkAgent,
  type WorkLedger,
  type WorkLedgerEvent,
  type WorkWait,
  type WorkWaitEnd,
} from "./work-record.js";
import { waitingFor } from "./work-record-links.js";
import { moveUp, WorkDraft, type WorkMove } from "./work-record-draft.js";

/**
 * pli_cd30d7e1: a turn that ends while commands or subagents it started still run, such as a watch
 * on the agent's own checks (rule_0336b0ee), has not stopped. The core sees that and records a wait
 * itself: no agent says it waits, and Lervo knows nothing of what runs. Rule 2 judges the end when
 * that work ends, which wakes the worker, or at a deadline. It names no tool, pull request, or
 * check.
 */
export const MAXIMUM_WAIT_MINUTES = 60;

/** How many waits one record may have in all, so waiting cannot stand in for work. */
export const MAXIMUM_WAITS = 3;

/** The wait that holds the record now: its worker has the move and has not been woken. */
export function heldWait(ledger: WorkLedger, itemId: string): WorkWait | null {
  const wait = ledger.waits.get(itemId);
  const record = ledger.records.get(itemId);
  if (wait === undefined || wait.ended !== null || record === undefined) return null;
  return withWorker(record, wait.agent) ? wait : null;
}

/** Ends the wait; `changed` when the end itself just changed the record, which a call then says. */
function endWait(
  draft: WorkDraft,
  itemId: string,
  wait: WorkWait,
  ended: WorkWaitEnd,
  changed = false,
): void {
  const { agent, since, until } = wait;
  const { agentId, workspaceId } = agent;
  const revision = changed ? draft.ledger.records.get(itemId)!.revision : null;
  draft.add({
    type: "plan.work.waiting",
    payload: { itemId, agentId, workspaceId, since, until, ended, revision },
  });
}

/**
 * The wait a turn's end starts when what the turn started still runs: only on a record that is its
 * worker's move, and only while the record has had fewer than {@link MAXIMUM_WAITS}. Otherwise
 * none, and the end is judged by rule 2 when that work ends, as before.
 */
export function waitForBackground(
  ledger: WorkLedger,
  input: { readonly itemId: string; readonly agent: WorkAgent; readonly now: string },
): WorkLedgerEvent[] {
  const { itemId, agent, now } = input;
  const record = ledger.records.get(itemId);
  if (record === undefined || !withWorker(record, agent)) return [];
  if ((ledger.waits.get(itemId)?.count ?? 0) >= MAXIMUM_WAITS) return [];
  const until = new Date(Date.parse(now) + MAXIMUM_WAIT_MINUTES * 60_000).toISOString();
  const { agentId, workspaceId } = agent;
  return [
    {
      type: "plan.work.waiting",
      payload: {
        itemId,
        agentId,
        workspaceId,
        since: now,
        until,
        ended: null,
        revision: record.revision,
      },
    },
  ];
}

/** A turn's end, as far as a wait is concerned. */
export interface WaitTurnEnd {
  readonly agent: WorkAgent;
  readonly normal: boolean;
  /**
   * When the end arrived, for an end that waited for what it left running and is judged now because
   * that work ended; null for any other end.
   */
  readonly heldSince: string | null;
}

/**
 * Whether a wait answers for this end, so rule 2 does not judge it. The end that started the wait is
 * judged when its background work ends: that wakes the worker, once. When its wait ended already,
 * nothing more happens. Any other end of the worker on the record ends the wait and goes on to rule
 * 2.
 */
export function waitAtTurnEnd(draft: WorkDraft, itemId: string, end: WaitTurnEnd): boolean {
  const own = draft.ledger.waits.get(itemId);
  const isOwn =
    end.heldSince !== null && own?.since === end.heldSince && sameParty(own.agent, end.agent);
  // Its wait ended already: the deadline, a later call, or a later turn judged it.
  if (isOwn && own.ended !== null) return true;
  const wait = heldWait(draft.ledger, itemId);
  if (wait === null || !sameParty(wait.agent, end.agent)) return false;
  if (isOwn && end.normal) {
    draft.change(itemId, "ready", {}, true);
    endWait(draft, itemId, wait, "watch", true);
    return true;
  }
  endWait(draft, itemId, wait, "turn");
  return false;
}

/**
 * What the agent's session started has all ended, so each wait of that agent in that conversation
 * is over. Its worker is woken on each record, once, as for the end the wait was for; a call made
 * while a turn runs waits for that turn. Only the record of the turn that runs now, `running`, is
 * not called: that turn's own end is judged.
 */
export function backgroundWorkEnded(
  ledger: WorkLedger,
  agent: WorkAgent,
  running: string | null,
): WorkMove {
  const draft = new WorkDraft(ledger, agent);
  for (const itemId of ledger.waits.keys()) {
    const wait = heldWait(draft.ledger, itemId);
    if (wait === null || !sameParty(wait.agent, agent)) continue;
    const woken = itemId !== running;
    if (woken) draft.change(itemId, "ready", {}, true);
    endWait(draft, itemId, wait, "watch", woken);
  }
  return draft.move(agent.workspaceId);
}

/** The earliest deadline of a wait that holds, or null. */
export function nextWaitEnd(ledger: WorkLedger): string | null {
  const deadlines = [...ledger.waits.keys()].flatMap((itemId) => {
    const wait = heldWait(ledger, itemId);
    return wait === null ? [] : [wait.until];
  });
  return deadlines.toSorted()[0] ?? null;
}

/**
 * Every wait whose deadline passed ends, and rule 2 judges the time it held as a turn that brought
 * nothing: the worker gets the record once more, or it goes one step up.
 */
export function waitsRunOut(ledger: WorkLedger, now: string): WorkMove {
  let current = ledger;
  const events: WorkLedgerEvent[] = [];
  const ran: string[] = [];
  for (const itemId of ledger.waits.keys()) {
    const wait = heldWait(current, itemId);
    if (wait === null || Date.parse(now) < Date.parse(wait.until)) continue;
    const draft = new WorkDraft(current, wait.agent);
    const record = current.records.get(itemId)!;
    // Work under it is open, or a call is still to come: it has not stopped.
    const moving =
      waitingFor(current, record).length > 0 ||
      record.callRevision > (current.called.get(itemId) ?? 0);
    if (!moving && record.again) moveUp(draft, record, wait.agent);
    else if (!moving) draft.change(itemId, "again", { again: true }, true);
    endWait(draft, itemId, wait, "timeout", !moving);
    events.push(...draft.events);
    ran.push(itemId);
    current = draft.ledger;
  }
  return { ok: true, itemId: ran[0] ?? "", events };
}
