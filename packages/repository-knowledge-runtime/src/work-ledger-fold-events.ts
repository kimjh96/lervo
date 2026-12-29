// The one way from a store's events into a work ledger that is read or kept: which events are taken,
// what of each reaches the fold, and the place the fold then stands at. A kept fold holds only what
// this came to, so the whole module is part of the fold's rules (ADR-1104,
// `work-ledger-fold-rules.mjs`). A reader that took events any other way would change what a kept
// fold holds under the same name.
import type { ProjectStorage } from "@lervo/project-storage";
import {
  foldWorkLedger,
  PLAN_LEDGER_ITEM_EVENT_TYPES,
  type PlanLedgerEvent,
  type WorkLedger,
  type WorkLedgerEvent,
} from "@lervo/repository-knowledge";

/** ADR-0700: the events a store's work ledger is the fold of. */
export const WORK_LEDGER_EVENT_TYPES = [
  "plan.work.changed",
  "plan.work.called",
  "plan.work.undelivered",
  "plan.work.held",
  "plan.work.unbacked",
  "plan.work.backed",
  "plan.work.next",
  "plan.work.waiting",
  "plan.work.shown",
  "plan.work.pushed",
] as const;
/**
 * The events a read folds: the work events and the plan events, whose items the fold keeps with
 * the records, so a process that has read nothing reads the plan from the kept head too.
 */
export const WORK_LEDGER_FOLDED_EVENT_TYPES = [
  ...WORK_LEDGER_EVENT_TYPES,
  ...PLAN_LEDGER_ITEM_EVENT_TYPES,
] as const;

/** How far a fold has read, by the last event it holds. */
export interface WorkLedgerFoldPlace {
  readonly seq: number;
  /** The event's identity, `null` from a store that gives none. */
  readonly event: { readonly eventId: string; readonly eventHash: string } | null;
}

/**
 * Folds the next `limit` events after `after` onto `ledger`, or answers `null` when there are none.
 * `events` says how many it folded: fewer than `limit` is the end of the store.
 */
export function foldNextWorkEvents(
  storage: Pick<ProjectStorage, "events">,
  ledger: WorkLedger,
  after: number,
  limit: number,
): { ledger: WorkLedger; place: WorkLedgerFoldPlace; events: number } | null {
  const page = storage.events.list({
    afterSeq: after,
    limit,
    types: WORK_LEDGER_FOLDED_EVENT_TYPES,
  });
  const newest = page.at(-1);
  if (newest === undefined) return null;
  return {
    ledger: foldWorkLedger(
      page.map(
        ({ type, payload }) => ({ type, payload }) as unknown as WorkLedgerEvent | PlanLedgerEvent,
      ),
      ledger,
    ),
    place: {
      seq: newest.seq,
      event:
        typeof newest.eventId === "string" && typeof newest.eventHash === "string"
          ? { eventId: newest.eventId, eventHash: newest.eventHash }
          : null,
    },
    events: page.length,
  };
}
