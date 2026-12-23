import {
  LERVO,
  sameParty,
  withWorker,
  type HandedWaitExit,
  type HandedWaitKind,
  type WorkAgent,
  type WorkLedger,
  type WorkLedgerEvent,
  type WorkRecord,
  type WorkWait,
  type WorkWaitEnd,
} from "./work-record.js";
import { workCircle } from "./work-record-circle.js";
import { HELD_WAITS } from "./work-ledger-kept.js";
import { waitingFor } from "./work-record-links.js";
import { moveUp, refuseWork, WorkDraft, type WorkMove } from "./work-record-draft.js";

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

/** The longest wait an agent may hand Lervo (ADR-0730). */
export const MAXIMUM_HANDED_WAIT_HOURS = 24;

/**
 * A run wait's runner ends its program at the deadline and writes the end. The core judges one
 * whose end is still unwritten only this long after the deadline, so the two never race.
 */
export const RUN_WAIT_GRACE_SECONDS = 60;

const handed = (wait: WorkWait): boolean => wait.on !== null;

/** The wait that holds the record now: its worker has the move and has not been woken. */
export function heldWait(ledger: WorkLedger, itemId: string): WorkWait | null {
  const wait = ledger.waits.get(itemId);
  const record = ledger.records.get(itemId);
  if (wait === undefined || wait.ended !== null || record === undefined) return null;
  return withWorker(record, wait.agent) ? wait : null;
}

/**
 * Whether the end of a wait on the record, of any kind, is still to be told: no call at or after it
 * reached the worker. A later change that calls again, such as a result under the record, moves
 * `callRevision` past the end and does not tell it (pli_ef4d5cad).
 */
export function waitEndUntold(ledger: WorkLedger, record: WorkRecord): boolean {
  const endedAt = ledger.waits.get(record.itemId)?.endedAt ?? null;
  return endedAt !== null && endedAt > (ledger.called.get(record.itemId) ?? 0);
}

/**
 * Whether the record calls its worker for the end of a wait the worker handed Lervo (ADR-0730),
 * which the worker has not answered since by making the record wait for another (pli_4dd7024c).
 */
export function calledByHandedWaitEnd(ledger: WorkLedger, record: WorkRecord): boolean {
  const wait = ledger.waits.get(record.itemId);
  if (wait === undefined || !handed(wait) || wait.answered) return false;
  return withWorker(record, wait.agent) && waitEndUntold(ledger, record);
}

/** Ends the wait; `changed` when the end itself just changed the record, which a call then says. */
function endWait(
  draft: WorkDraft,
  itemId: string,
  wait: WorkWait,
  ended: WorkWaitEnd,
  changed = false,
  exit: HandedWaitExit | null = null,
): void {
  const { agent, since, until, on } = wait;
  const { agentId, workspaceId } = agent;
  const revision = changed ? draft.ledger.records.get(itemId)!.revision : null;
  draft.add({
    type: "plan.work.waiting",
    payload: {
      itemId,
      agentId,
      workspaceId,
      since,
      until,
      ended,
      revision,
      ...(on === null ? {} : { on }),
      ...(exit === null ? {} : exit),
    },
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
  // A wait the agent handed answers for the end; the core's own wait does not replace it.
  const held = heldWait(ledger, itemId);
  if (held !== null && handed(held)) return [];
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
  // A handed wait holds through every end of the worker's turn; only its own end judges it.
  if (handed(wait)) return true;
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
  for (const itemId of ledger.waits.indexed(HELD_WAITS).map(([itemId]) => itemId)) {
    const wait = heldWait(draft.ledger, itemId);
    if (wait === null || handed(wait) || !sameParty(wait.agent, agent)) continue;
    const woken = itemId !== running;
    if (woken) draft.change(itemId, "ready", {}, true);
    endWait(draft, itemId, wait, "watch", woken);
  }
  return draft.move(agent.workspaceId);
}

const plusSeconds = (time: string, seconds: number): string =>
  new Date(Date.parse(time) + seconds * 1000).toISOString();

/**
 * The earliest time a wait that holds is judged, or null: its deadline, or for a run wait the grace
 * after it, since its runner ends the program at the deadline and writes that end itself. With
 * `after`, only times later than it count, so one that passed hides no other that is to come.
 */
export function nextWaitEnd(ledger: WorkLedger, after: string | null = null): string | null {
  const deadlines = ledger.waits
    .indexed(HELD_WAITS)
    .map(([itemId]) => itemId)
    .flatMap((itemId) => {
      const wait = heldWait(ledger, itemId);
      if (wait === null) return [];
      return [wait.on === "run" ? plusSeconds(wait.until, RUN_WAIT_GRACE_SECONDS) : wait.until];
    });
  return deadlines.filter((at) => after === null || at > after).toSorted()[0] ?? null;
}

const COMMIT = /^[a-f0-9]{40,64}$/u;

/**
 * The worker hands its record a wait that outlives its session (ADR-0730): a program Lervo runs
 * apart from it, a time, or a commit the default branch is to hold (ADR-0737), named in full. Only
 * on its own move as the worker, and within the longest wait. It replaces the wait that holds.
 */
export function handWait(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly agent: WorkAgent;
    readonly on: HandedWaitKind;
    readonly now: string;
    readonly until: string;
    /** With `landed` only: the full ID of the commit it waits for. */
    readonly commit?: string;
  },
): WorkMove {
  const { itemId, agent, on, now, until, commit } = input;
  const longest = Date.parse(now) + MAXIMUM_HANDED_WAIT_HOURS * 3_600_000;
  if (!(Date.parse(until) > Date.parse(now) && Date.parse(until) <= longest))
    throw new RangeError(
      `A handed wait ends after now and within ${MAXIMUM_HANDED_WAIT_HOURS} hours.`,
    );
  if ((on === "landed") !== (commit !== undefined && COMMIT.test(commit)))
    throw new RangeError("A landed wait, and only it, names one commit in full.");
  const record = ledger.records.get(itemId);
  if (record === undefined) return refuseWork("work_unknown", itemId);
  if (record.state !== "open") return refuseWork("work_ended", itemId);
  if (!withWorker(record, agent)) return refuseWork("work_not_yours", itemId);
  const { agentId, workspaceId } = agent;
  const payload = {
    itemId,
    agentId,
    workspaceId,
    since: now,
    until,
    ended: null,
    on,
    ...(commit === undefined ? {} : { commit }),
  };
  return {
    ok: true,
    itemId,
    events: [{ type: "plan.work.waiting", payload: { ...payload, revision: record.revision } }],
  };
}

/**
 * ADR-0737: the worker makes its record wait for another record it is not linked to, such as its
 * merge for the release record. That record joins its `after` list, so the record has the `record`
 * wait, rule 2 does not judge its turn ends, and it is called when that record ends. It also answers
 * the end of a handed wait that still calls the worker, so naming a record it waits for already is
 * written while that call is pending, and changes nothing otherwise.
 */
export function waitForRecord(
  ledger: WorkLedger,
  input: { readonly itemId: string; readonly agent: WorkAgent; readonly forItemId: string },
): WorkMove {
  const { itemId, agent, forItemId } = input;
  const record = ledger.records.get(itemId);
  if (record === undefined) return refuseWork("work_unknown", itemId);
  if (record.state !== "open") return refuseWork("work_ended", itemId);
  if (!withWorker(record, agent)) return refuseWork("work_not_yours", itemId);
  const target = ledger.records.get(forItemId);
  if (target === undefined) return refuseWork("work_unknown", forItemId);
  if (target.state !== "open") return refuseWork("work_ended", forItemId);
  const circle = forItemId === itemId ? [itemId] : workCircle(ledger, itemId, forItemId);
  if (circle !== null) return refuseWork("work_circle", forItemId, circle);
  const named = record.after.includes(forItemId);
  if (named && !calledByHandedWaitEnd(ledger, record)) return { ok: true, itemId, events: [] };
  const draft = new WorkDraft(ledger, agent);
  draft.change(itemId, "waits_for", {
    after: named ? record.after : [...record.after, forItemId],
  });
  return draft.move(itemId);
}

/** A handed wait's end: met, timed out, or not seen. Its worker is woken once and told why. */
export interface HandedWaitEnd {
  readonly itemId: string;
  /** When the wait began, so an end of a wait replaced since changes nothing. */
  readonly since: string;
  readonly ended: "met" | "timeout" | "lost";
  /** How a run wait's program ended, when that is known. */
  readonly exit: HandedWaitExit | null;
}

/**
 * Ends the handed wait that began at `since`, when it still holds: the worker is called once, and
 * `again` does not change, so the wake is no step of rule 2. Otherwise nothing is written: its
 * record left the worker, a new wait replaced it, or its end was written already.
 */
export function handedWaitEnded(ledger: WorkLedger, end: HandedWaitEnd): WorkMove {
  const wait = heldWait(ledger, end.itemId);
  // Without the wait, nothing is written; the draft's party is never recorded.
  const draft = new WorkDraft(ledger, wait?.agent ?? LERVO);
  if (wait === null || !handed(wait) || wait.since !== end.since) return draft.move(end.itemId);
  draft.change(end.itemId, "ready", {}, true);
  endWait(draft, end.itemId, wait, end.ended, true, end.exit);
  return draft.move(end.itemId);
}

/** The run waits that hold, for the core to read what their runners left. */
export function heldRunWaits(
  ledger: WorkLedger,
): { itemId: string; agent: WorkAgent; since: string; until: string }[] {
  return ledger.waits
    .indexed(HELD_WAITS)
    .map(([itemId]) => itemId)
    .flatMap((itemId) => {
      const wait = heldWait(ledger, itemId);
      if (wait?.on !== "run") return [];
      return [{ itemId, agent: wait.agent, since: wait.since, until: wait.until }];
    });
}

/** The landed waits that hold, for the core to see whether the default branch holds their commit. */
export function heldLandedWaits(
  ledger: WorkLedger,
): { itemId: string; agent: WorkAgent; since: string; until: string; commit: string }[] {
  return ledger.waits
    .indexed(HELD_WAITS)
    .map(([itemId]) => itemId)
    .flatMap((itemId) => {
      const wait = heldWait(ledger, itemId);
      if (wait?.on !== "landed" || wait.commit === null) return [];
      return [
        { itemId, agent: wait.agent, since: wait.since, until: wait.until, commit: wait.commit },
      ];
    });
}

/**
 * Every wait whose deadline passed ends. A time wait is met; a landed wait whose commit never came
 * times out and wakes its worker, who said what it waits for. For the core's own wait, rule 2
 * judges the time it held as a turn that brought nothing: the worker gets the record once more, or
 * it goes one step up.
 */
export function waitsRunOut(ledger: WorkLedger, now: string): WorkMove {
  let current = ledger;
  const events: WorkLedgerEvent[] = [];
  const ran: string[] = [];
  for (const itemId of ledger.waits.indexed(HELD_WAITS).map(([itemId]) => itemId)) {
    const wait = heldWait(current, itemId);
    // A run wait's end is its runner's to write, or the core's from what the runner left.
    if (wait === null || wait.on === "run" || Date.parse(now) < Date.parse(wait.until)) continue;
    const draft = new WorkDraft(current, wait.agent);
    if (wait.on !== null) {
      // The time the agent handed has come, or the commit it named never landed by then.
      draft.change(itemId, "ready", {}, true);
      endWait(draft, itemId, wait, wait.on === "time" ? "met" : "timeout", true);
      events.push(...draft.events);
      ran.push(itemId);
      current = draft.ledger;
      continue;
    }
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
