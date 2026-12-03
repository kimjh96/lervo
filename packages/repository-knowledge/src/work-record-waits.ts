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
import {
  moveUp,
  openWork,
  refused,
  refuseWork,
  stoppedAgent,
  WorkDraft,
  type WorkMove,
} from "./work-record-draft.js";

/**
 * pli_7a000996: a worker that waits on its own pull request's checks with a background watch ends
 * its turn while the watch runs (rule_0336b0ee). Its wait keeps rule 2 from reading that end as
 * stopped work. The watch's end wakes it; a deadline bounds the wait, and then rule 2 applies.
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
  const { agent, pullRequest, since, until } = wait;
  const { agentId, workspaceId } = agent;
  const revision = changed ? draft.ledger.records.get(itemId)!.revision : null;
  draft.add({
    type: "plan.work.waiting",
    payload: { itemId, agentId, workspaceId, pullRequest, since, until, ended, revision },
  });
}

/** The worker says it waits on its pull request's checks; a new wait replaces the one before. */
export function waitForChecks(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly by: WorkAgent;
    readonly pullRequest: number;
    readonly minutes: number;
    readonly now: string;
  },
): WorkMove {
  const { itemId, by } = input;
  if (stoppedAgent(ledger, by)) return refuseWork("work_you_are_stopped", itemId);
  const record = openWork(ledger, itemId);
  if (refused(record)) return record;
  if (!sameParty(record.with, by) || !sameParty(record.worker, by) || record.result !== null)
    return refuseWork("work_not_yours", itemId);
  if ((ledger.waits.get(itemId)?.count ?? 0) >= MAXIMUM_WAITS)
    return refuseWork("work_waits_spent", itemId);
  const minutes = Math.min(Math.max(1, Math.floor(input.minutes)), MAXIMUM_WAIT_MINUTES);
  const until = new Date(Date.parse(input.now) + minutes * 60_000).toISOString();
  const draft = new WorkDraft(ledger, by);
  draft.add({
    type: "plan.work.waiting",
    payload: {
      itemId,
      agentId: by.agentId,
      workspaceId: by.workspaceId,
      pullRequest: input.pullRequest,
      since: input.now,
      until,
      ended: null,
      revision: record.revision,
    },
  });
  return draft.move(itemId);
}

/** A turn's end, as far as a wait is concerned. */
export interface WaitTurnEnd {
  readonly agent: WorkAgent;
  readonly normal: boolean;
  /** When the turn started; null when the process that judges it did not see it start. */
  readonly startedAt: string | null;
  /** It is judged now because the commands and subagents it left running have ended. */
  readonly watchEnded: boolean;
}

/**
 * Whether a wait answers for this end, so rule 2 does not judge it. The turn that declared the wait
 * ends with the record left as it is; the watch's end wakes the worker. Any other end, or a later
 * turn's, ends the wait and goes on to rule 2.
 */
export function waitAtTurnEnd(draft: WorkDraft, itemId: string, end: WaitTurnEnd): boolean {
  const wait = heldWait(draft.ledger, itemId);
  if (wait === null || !sameParty(wait.agent, end.agent)) return false;
  if (end.normal && end.watchEnded) {
    draft.change(itemId, "ready", {}, true);
    endWait(draft, itemId, wait, "watch", true);
    return true;
  }
  const declared = end.startedAt === null || Date.parse(end.startedAt) <= Date.parse(wait.since);
  if (end.normal && declared) return true;
  endWait(draft, itemId, wait, "turn");
  return false;
}

/** The watch ended while a later turn of the agent already runs: that turn's end is judged. */
export function watchEndedInTurn(ledger: WorkLedger, agent: WorkAgent): WorkMove {
  const draft = new WorkDraft(ledger, agent);
  for (const itemId of ledger.waits.keys()) {
    const wait = heldWait(draft.ledger, itemId);
    if (wait !== null && sameParty(wait.agent, agent)) endWait(draft, itemId, wait, "watch");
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
