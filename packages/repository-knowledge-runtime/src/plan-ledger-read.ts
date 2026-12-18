import type { ProjectStorage } from "@lervo/project-storage";
import {
  foldPlanLedgerEvents,
  PLAN_LEDGER_ITEM_EVENT_TYPES,
  planLedgerOf,
  type PlanItem,
  type PlanLedger,
  type PlanLedgerEvent,
} from "@lervo/repository-knowledge";

const PAGE = 500;

type ReadStorage = Pick<ProjectStorage, "events"> & Partial<Pick<ProjectStorage, "paths">>;

/**
 * The plan ledger of one store as this process last read it: the folded items, the event it was
 * read up to, and the ledger made from them. A read folds only the plan events written since, and
 * makes a new ledger only when one arrived; a store replaced under the same path is read again
 * from its start.
 */
class PlanLedgerRead {
  private items = new Map<string, PlanItem>();
  private seq = 0;
  private last: { eventId: string; eventHash: string } | null = null;
  private ledger: PlanLedger | null = null;

  of(storage: ReadStorage): PlanLedger {
    this.restartIfReplaced(storage);
    while (this.foldPage(storage));
    return (this.ledger ??= planLedgerOf(this.items));
  }

  private restartIfReplaced(storage: ReadStorage): void {
    const head = storage.events.latest()?.seq ?? 0;
    const kept = this.last === null ? null : storage.events.get(this.last.eventId);
    const replaced =
      this.last !== null && (kept?.seq !== this.seq || kept?.eventHash !== this.last.eventHash);
    if (head >= this.seq && !replaced) return;
    this.items = new Map();
    this.seq = 0;
    this.last = null;
    this.ledger = null;
  }

  /** Folds the next page; true when a full page was read, so more may follow. */
  private foldPage(storage: ReadStorage): boolean {
    const page = storage.events.list({
      afterSeq: this.seq,
      limit: PAGE,
      types: PLAN_LEDGER_ITEM_EVENT_TYPES,
    });
    if (page.length === 0) return false;
    foldPlanLedgerEvents(
      page.map(({ type, payload }) => ({ type, payload }) as PlanLedgerEvent),
      this.items,
    );
    const newest = page.at(-1)!;
    this.seq = newest.seq;
    this.last = { eventId: newest.eventId, eventHash: newest.eventHash };
    this.ledger = null;
    return page.length === PAGE;
  }
}

const reads = new WeakMap<object, PlanLedgerRead>();
/**
 * The read of each store this process opened, by its data directory. Every hook opens a fresh
 * handle, and the memory a tool hook delivers checks its plan anchors against this ledger, so a
 * read kept per handle folded every plan event again on each tool call: on 2026-12-18 that was
 * 8,900 events and about 1.4 s of every served tool hook. Events are append-only and every read
 * starts from what is committed, so a read kept across handles stays exact.
 */
const readsByStore = new Map<string, PlanLedgerRead>();

function readOf(storage: ReadStorage): PlanLedgerRead {
  const store = storage.paths?.data;
  if (store !== undefined) {
    const known = readsByStore.get(store) ?? new PlanLedgerRead();
    readsByStore.set(store, known);
    return known;
  }
  const known = reads.get(storage.events) ?? new PlanLedgerRead();
  reads.set(storage.events, known);
  return known;
}

/** The plan ledger of this store, folded from the events written since this process last read it. */
export function readPlanLedger(storage: ReadStorage): PlanLedger {
  return readOf(storage).of(storage);
}
