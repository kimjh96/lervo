import {
  foldWorkLedger,
  partyKey,
  sameParty,
  type WorkAgent,
  type WorkCause,
  type WorkChange,
  type WorkLedger,
  type WorkLedgerEvent,
  type WorkParty,
  type WorkRecord,
} from "./work-record.js";
import type { HoldingWord } from "./work-record-approval.js";
import { oneStepUp, waitingFor, openRecords } from "./work-record-links.js";
import { openReviews, shownResults, shownWithParent } from "./work-record-shown.js";
import { bringsOnlyOwnEnds } from "./work-record-taken.js";

/**
 * ADR-0700: how one move is put together. Every change of it is decided on the ledger as the
 * changes before it left it, and the store writes all its events together or none.
 */
export type WorkRefusalCode =
  | "work_unknown"
  | "work_ended"
  | "work_not_yours"
  | "work_not_above"
  | "work_upward"
  | "work_circle"
  | "work_waits"
  | "work_not_approved"
  | "work_result_unapproved"
  | "work_worker_gone"
  | "work_same_worker"
  | "work_parent_not_yours"
  | "work_open_elsewhere"
  /** The same work is open and names another of the owner's messages, or none (ADR-0993). */
  | "work_open_other_origin"
  | "work_own_review"
  /**
   * A second move with nothing new reached work its mover's earlier move sent up to the owner; only
   * the owner or the owner's delegate moves it now (pli_99a0979b).
   */
  | "work_with_owner"
  | "work_stopped"
  | "work_stopped_gone"
  | "work_you_are_stopped"
  | "work_verdict_needed"
  /** The requester takes a result with `done` alone; a verdict or commit would be ignored. */
  | "work_take_has_no_verdict"
  /** A take named a commit for a result that names none, and main does not hold it (ADR-0771). */
  | "work_take_off_main"
  /** An approval on a closed review named no commit, or one main does not hold (ADR-0771). */
  | "work_lift_off_main"
  /** A next step named a record that does not bring the agent back (pli_a0cabb24). */
  | "work_next_not_yours"
  /** More next steps than one naming holds. */
  | "work_next_too_many";

export type WorkMove =
  | { readonly ok: true; readonly itemId: string; readonly events: readonly WorkLedgerEvent[] }
  | {
      readonly ok: false;
      readonly code: WorkRefusalCode;
      readonly itemId: string | null;
      /** The circle, or what the record waits for, for those codes. */
      readonly involves: readonly string[];
      /** The reviewers' words that hold an unapproved result, for the approval codes. */
      readonly holding?: readonly HoldingWord[];
    };

export function refuseWork(
  code: WorkRefusalCode,
  itemId: string | null,
  involves: readonly string[] = [],
  holding: readonly HoldingWord[] = [],
): WorkMove {
  return holding.length === 0
    ? { ok: false, code, itemId, involves }
    : { ok: false, code, itemId, involves, holding };
}

/** The changes of one move, each decided on the ledger as the changes before it left it. */
export class WorkDraft {
  readonly events: WorkLedgerEvent[] = [];

  constructor(
    private current: WorkLedger,
    readonly by: WorkParty,
  ) {}

  get ledger(): WorkLedger {
    return this.current;
  }

  add(event: WorkLedgerEvent): void {
    this.events.push(event);
    this.current = foldWorkLedger([event], this.current);
  }

  /** A question for the owner is created `asked`; any other record, `assigned`. */
  create(
    record: Omit<WorkRecord, "revision" | "callRevision">,
    message?: WorkChange["message"],
    cause: Extract<WorkCause, "assigned" | "asked"> = "assigned",
  ): void {
    this.add({
      type: "plan.work.changed",
      payload: {
        record: { ...record, revision: 1, callRevision: 1 },
        cause,
        by: this.by,
        ...(message === undefined ? {} : { message }),
      },
    });
  }

  change(
    itemId: string,
    cause: WorkCause,
    fields: Partial<Omit<WorkRecord, "itemId" | "revision" | "callRevision">>,
    call = false,
    message?: WorkChange["message"],
  ): WorkRecord {
    const before = this.current.records.get(itemId)!;
    const revision = before.revision + 1;
    const record = {
      ...before,
      ...fields,
      revision,
      callRevision: call ? revision : before.callRevision,
    };
    this.add({
      type: "plan.work.changed",
      payload: { record, cause, by: this.by, ...(message === undefined ? {} : { message }) },
    });
    return record;
  }

  /** Takes back the record's call that was still to come: its worker knows all that it brings. */
  withdrawCall(itemId: string): void {
    const before = this.current.records.get(itemId)!;
    const callRevision = this.current.called.get(itemId) ?? 0;
    const record = { ...before, revision: before.revision + 1, callRevision, urgent: false };
    this.add({ type: "plan.work.changed", payload: { record, cause: "ready", by: this.by } });
  }

  move(itemId: string): WorkMove {
    return { ok: true, itemId, events: this.events };
  }
}

/** Nothing was tried since anything new came. */
export const FRESH = {
  again: false,
  askedOf: [],
  handedBy: [],
  sentBack: null,
} as const;

/** Moves the record one step up, with its result or its question; at the top it calls nobody. */
export function moveUp(
  draft: WorkDraft,
  record: WorkRecord,
  from: WorkParty,
  cause: Extract<WorkCause, "up" | "unread"> = "up",
): void {
  const to = oneStepUp(draft.ledger, record, from);
  draft.change(record.itemId, cause, { with: to, again: false }, to.kind === "agent");
}

/**
 * A review ended: a result that waits for it on its own, not with the record it belongs to, calls
 * its requester when no other review of it is open, or at once for a problem.
 */
function callReviewed(draft: WorkDraft, reviewed: WorkRecord, problem: boolean): void {
  const alone = reviewed.state === "open" && reviewed.result !== null;
  if (!alone || reviewed.with.kind !== "agent" || shownWithParent(draft.ledger, reviewed)) return;
  if (problem) draft.change(reviewed.itemId, "problem", { urgent: true }, true);
  else if (openReviews(draft.ledger, reviewed.itemId).length === 0)
    draft.change(reviewed.itemId, "ready", { again: false }, true);
}

/**
 * pli_320abd04: the worker's own move readied the record while the program or landing it handed
 * Lervo to watch is still to come (ADR-0730). The worker knows its own move, and that wait's end
 * calls it, so the move makes no call. A result under the record that is still to be shown rides on
 * the call, so it is made. A time wait does not count: the worker chose a time to look at work
 * that may now go on sooner. Of the calls of 2026-12-17 to 12-24, the worker moved the record within
 * 30 minutes after 0 of 36 under a run or landed wait, and after 3 of 8 under a time wait.
 */
function awaitsOwnWatch(draft: WorkDraft, record: WorkRecord): boolean {
  const wait = draft.ledger.waits.get(record.itemId);
  if (wait === undefined || wait.ended !== null) return false;
  if (wait.on !== "run" && wait.on !== "landed") return false;
  if (!sameParty(wait.agent, record.worker) || !sameParty(draft.by, record.worker)) return false;
  return shownResults(draft.ledger, record).length === 0;
}

/**
 * What an end is to whoever waits for it. `ended`: the work ended, or brought its result. `problem`:
 * a review found one. `taken`: somebody took a result that was given, and told of, before.
 */
export type WorkEndNews = "ended" | "problem" | "taken";

/**
 * ADR-1085: the worker itself took a result it was called for when that result came, and handed the
 * record a wait of any kind. Taking tells it nothing, and that wait's end still calls it, so nothing
 * is written: a change would put a new call in place of the wait. A wait on a time counts here, as
 * the work could go on since the result came, not since it was taken. On 2026-12-28 five records of
 * one agent that waited for the next day were called within minutes of taking one result.
 */
function tookUnderOwnWait(draft: WorkDraft, record: WorkRecord): boolean {
  const wait = draft.ledger.waits.get(record.itemId);
  if (wait === undefined || wait.ended !== null || wait.on === null) return false;
  return sameParty(wait.agent, record.worker) && sameParty(draft.by, record.worker);
}

/**
 * Work ended or brought a result: whoever waits for it is called when nothing else is open under
 * them, or at once for a problem. A result from somebody else is written as a call in any case;
 * `agentCallBlock` lets it out once nobody but the worker owes anything there (ADR-1127). The
 * record whose own turn is running is not called. A call still to come that the worker's own end
 * leaves with nothing to tell is withdrawn.
 */
export function callWaiting(
  draft: WorkDraft,
  ended: WorkRecord,
  turn: { readonly itemId: string | null; readonly agent: WorkAgent },
  news: WorkEndNews = "ended",
): void {
  const reviewed = ended.reviews === null ? undefined : draft.ledger.records.get(ended.reviews);
  if (reviewed !== undefined) callReviewed(draft, reviewed, news === "problem");
  const waiting = openRecords(draft.ledger).filter(
    (item) =>
      item.result === null &&
      (item.itemId === ended.parentId ||
        item.itemId === reviewed?.parentId ||
        item.after.includes(ended.itemId)),
  );
  for (const item of waiting) {
    if (!sameParty(item.with, item.worker)) continue;
    if (news !== "taken" || !tookUnderOwnWait(draft, item))
      tellWaiting(draft, item, { ended, turn, news });
    const now = draft.ledger.records.get(item.itemId)!;
    const called = now.callRevision > item.callRevision;
    const over = ended.state !== "open";
    if (over && !called && bringsOnlyOwnEnds(draft.ledger, now)) draft.withdrawCall(item.itemId);
  }
}

/** Writes what an end is to one record that waited for it, and whether it calls its worker. */
function tellWaiting(
  draft: WorkDraft,
  item: WorkRecord,
  {
    ended,
    turn,
    news,
  }: {
    readonly ended: WorkRecord;
    readonly turn: { readonly itemId: string | null; readonly agent: WorkAgent };
    readonly news: WorkEndNews;
  },
): void {
  const problem = news === "problem";
  const isParent = item.itemId === ended.parentId;
  // A result from below, by somebody else, is new: a question after it is not a repeat.
  const brought = isParent && ended.result !== null && !sameParty(ended.worker, item.worker);
  const fresh = brought ? { again: false, askedOf: [], handedBy: [] } : {};
  const own = item.itemId === turn.itemId && sameParty(item.with, turn.agent);
  if (problem && isParent && !own)
    draft.change(item.itemId, "problem", { ...fresh, urgent: true }, true);
  else if (!own && waitingFor(draft.ledger, item).length === 0)
    draft.change(item.itemId, "ready", { ...fresh, again: false }, !awaitsOwnWatch(draft, item));
  else if (!own && brought && news === "ended") draft.change(item.itemId, "ready", fresh, true);
  else if (brought && (item.again || item.askedOf.length > 0 || item.handedBy.length > 0))
    draft.change(item.itemId, "ready", fresh);
}

/** The open record, or why it cannot be changed. */
export function openWork(ledger: WorkLedger, itemId: string): WorkRecord | WorkMove {
  const record = ledger.records.get(itemId);
  if (record === undefined) return refuseWork("work_unknown", itemId);
  return record.state === "open" ? record : refuseWork("work_ended", itemId);
}

/** A stopped agent's commands start nothing until the owner writes to it. */
export function stoppedAgent(ledger: WorkLedger, by: WorkAgent): boolean {
  return ledger.holds.get(partyKey(by))?.reason === "stopped";
}

export const refused = (value: WorkRecord | WorkMove): value is WorkMove => "ok" in value;
