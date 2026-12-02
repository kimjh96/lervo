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
  | "work_not_approved"
  | "work_worker_gone"
  | "work_same_worker"
  | "work_no_turn"
  | "work_own_review"
  | "work_stopped";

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

  constructor(
    private current: WorkLedger,
    private readonly by: WorkParty,
  ) {}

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
      payload: {
        record: { ...record, revision: 1, callRevision: 1 },
        cause: "assigned",
        by: this.by,
      },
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
    this.add({ type: "plan.work.changed", payload: { record, cause, by: this.by } });
    return record;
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

/** The next party above the one that has the move; the owner above everyone. */
function oneStepUp(ledger: WorkLedger, record: WorkRecord, from: WorkParty): WorkParty {
  const above = partiesAbove(ledger, record);
  return above[above.findIndex((party) => sameParty(party, from)) + 1] ?? OWNER;
}

/** Moves the record one step up, with its result or its question; at the top it calls nobody. */
export function moveUp(draft: WorkDraft, record: WorkRecord, from: WorkParty): void {
  const to = oneStepUp(draft.ledger, record, from);
  draft.change(record.itemId, "up", { with: to, again: false }, to.kind === "agent");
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
  const reviewed = ended.reviews === null ? undefined : draft.ledger.records.get(ended.reviews);
  const waiting = [...draft.ledger.records.values()].filter(
    (item) =>
      item.state === "open" &&
      item.result === null &&
      (item.itemId === ended.parentId ||
        item.itemId === reviewed?.parentId ||
        item.after.includes(ended.itemId)),
  );
  for (const item of waiting) {
    const isParent = item.itemId === ended.parentId;
    if (!sameParty(item.with, item.worker)) continue;
    // A result from below, by somebody else, is new: a question after it is not a repeat.
    const brought = isParent && ended.result !== null && !sameParty(ended.worker, item.worker);
    const fresh = brought ? { again: false, askedOf: [], handedBy: [] } : {};
    const own = item.itemId === turn.itemId && sameParty(item.with, turn.agent);
    if (problem && isParent && !own)
      draft.change(item.itemId, "problem", { ...fresh, urgent: true }, true);
    else if (!own && waitingFor(draft.ledger, item).length === 0)
      draft.change(item.itemId, "ready", { ...fresh, again: false }, true);
    else if (brought && (item.again || item.askedOf.length > 0 || item.handedBy.length > 0))
      draft.change(item.itemId, "ready", fresh);
  }
}
