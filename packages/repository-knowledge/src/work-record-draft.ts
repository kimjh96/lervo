import {
  foldWorkLedger,
  OWNER,
  partiesAbove,
  sameParty,
  waitingFor,
  type WorkAgent,
  type WorkCause,
  type WorkLedger,
  type WorkLedgerEvent,
  type WorkParty,
  type WorkRecord,
} from "./work-record.js";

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
  | "work_not_approved";

export type WorkMove =
  | { readonly ok: true; readonly itemId: string; readonly events: readonly WorkLedgerEvent[] }
  | {
      readonly ok: false;
      readonly code: WorkRefusalCode;
      readonly itemId: string | null;
      /** The circle, or what the record waits for, for those codes. */
      readonly involves: readonly string[];
    };

export function refuseWork(
  code: WorkRefusalCode,
  itemId: string | null,
  involves: readonly string[] = [],
): WorkMove {
  return { ok: false, code, itemId, involves };
}

/** The changes of one move, each decided on the ledger as the changes before it left it. */
export class WorkDraft {
  readonly events: WorkLedgerEvent[] = [];

  constructor(private current: WorkLedger) {}

  get ledger(): WorkLedger {
    return this.current;
  }

  add(event: WorkLedgerEvent): void {
    this.events.push(event);
    this.current = foldWorkLedger([event], this.current);
  }

  create(record: Omit<WorkRecord, "revision" | "callRevision">): void {
    this.add({
      type: "plan.work.changed",
      payload: { record: { ...record, revision: 1, callRevision: 1 }, cause: "assigned" },
    });
  }

  change(
    itemId: string,
    cause: WorkCause,
    fields: Partial<Omit<WorkRecord, "itemId" | "revision" | "callRevision">>,
    call = false,
  ): WorkRecord {
    const before = this.current.records.get(itemId)!;
    const revision = before.revision + 1;
    const record = {
      ...before,
      ...fields,
      revision,
      callRevision: call ? revision : before.callRevision,
    };
    this.add({ type: "plan.work.changed", payload: { record, cause } });
    return record;
  }

  move(itemId: string): WorkMove {
    return { ok: true, itemId, events: this.events };
  }
}

/** The next party above the one that has the move; the owner above everyone. */
export function oneStepUp(ledger: WorkLedger, record: WorkRecord, from: WorkParty): WorkParty {
  const above = partiesAbove(ledger, record);
  return above[above.findIndex((party) => sameParty(party, from)) + 1] ?? OWNER;
}

/** Moves the record one step up; at the top it calls nobody. */
export function moveUp(draft: WorkDraft, record: WorkRecord, from: WorkParty): void {
  const to = oneStepUp(draft.ledger, record, from);
  draft.change(
    record.itemId,
    "up",
    { with: to, again: false, question: false, result: null },
    to.kind === "agent",
  );
}

/**
 * Work ended or brought a result: whoever waits for it is called when nothing else is open under
 * them, or at once for a problem. The record whose own turn is running is not called.
 */
export function callWaiting(
  draft: WorkDraft,
  ended: WorkRecord,
  turn: { readonly itemId: string | null; readonly agent: WorkAgent },
  problem = false,
): void {
  const waiting = [...draft.ledger.records.values()].filter(
    (item) =>
      item.state === "open" &&
      item.result === null &&
      (item.itemId === ended.parentId || item.after.includes(ended.itemId)),
  );
  for (const item of waiting) {
    const isParent = item.itemId === ended.parentId;
    if (!sameParty(item.with, item.worker)) continue;
    if (item.itemId === turn.itemId && sameParty(item.with, turn.agent)) continue;
    if (problem && isParent) draft.change(item.itemId, "problem", { problem: true }, true);
    else if (waitingFor(draft.ledger, item).length === 0)
      draft.change(item.itemId, "ready", { again: false }, true);
  }
}
