import type { ProjectStorage } from "@lervo/project-storage";
import {
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  type WorkLedger,
  type WorkLedgerEvent,
} from "@lervo/repository-knowledge";

import type { KeptFoldWrite } from "./kept-fold-file.js";
import { readWorkLedgerFoldFile, writeWorkLedgerFoldFile } from "./work-ledger-fold-file.js";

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
const PAGE = 500;
/**
 * The work events a read folds past the fold kept beside the store before it keeps its own: about
 * what one page of events costs to list on a loaded host, against one write of the whole ledger.
 */
const KEEP_AFTER_EVENTS = PAGE;

type ReadStorage = Pick<ProjectStorage, "events"> &
  Partial<Pick<ProjectStorage, "paths" | "readOnly">>;

/**
 * What a keep came to: the work events read past the fold kept last, and the fold's write. Without
 * a write it is `current`, nothing was read past the kept fold, or `no_events`, the store has no
 * work event to keep a fold of.
 */
export interface WorkLedgerKeep {
  readonly unkept: number;
  readonly fold: KeptFoldWrite | "current" | "no_events";
}

/**
 * The ledger as it was last read, and the event it was read up to; a caller keeps it. A process's
 * first read of a store starts from the fold kept beside it, when its code made one, and every read
 * keeps its own there once it has folded `KEEP_AFTER_EVENTS` past it, so a one-shot command lists
 * only the work events written since the last process that read them (pli_c7df2503).
 */
export class WorkLedgerRead {
  private ledger: WorkLedger = EMPTY_WORK_LEDGER;
  private seq = 0;
  /**
   * The last event folded, by which a store recreated at the same place is told apart. Its hash
   * chains every event before it, so a store with another history never matches.
   */
  private last: { eventId: string; eventHash: string } | null = null;
  /** The work events folded since the fold this read started from or kept last. */
  private unkept = 0;

  /**
   * Reads what is new, or all of it when the store is not the one that was read before: its head
   * is behind, or the last event folded is no longer where it was.
   */
  of(storage: ReadStorage): WorkLedger {
    this.foldToEnd(storage);
    this.keepIfDue(storage);
    return this.ledger;
  }

  /**
   * Reads as `of` does but keeps no fold: a read under the store's write lock must not hold it for
   * a write of the whole ledger, which a read before the lock keeps instead.
   */
  ofUnderLock(storage: ReadStorage): WorkLedger {
    this.foldToEnd(storage);
    return this.ledger;
  }

  /**
   * Reads as `of` does, but gives the event loop back after every page and stops once
   * `deadlineMs` (on `performance.now()`'s clock) has passed with pages still to read: then it
   * answers null, and the pages it folded stay for the next read. A process's first read without a
   * kept fold folds the whole history, about 1 s of synchronous work on the owner's store with
   * 31,682 work events and 17 to 40 s on a contended host, which no budget could cut short
   * (pli_c65a9dd1).
   */
  async within(storage: ReadStorage, deadlineMs: number): Promise<WorkLedger | null> {
    this.startFromKept(storage);
    this.restartIfReplaced(storage);
    for (;;) {
      if (!this.foldPage(storage)) {
        this.keepIfDue(storage);
        return this.ledger;
      }
      await yieldToEventLoop();
      if (performance.now() >= deadlineMs) return null;
      // Another read of this store may have moved on, or found it replaced, while this one waited.
      this.restartIfReplaced(storage);
    }
  }

  /**
   * Reads to the end and keeps the fold beside the store whenever it read anything past the last
   * one kept, however little. `lervo upgrade` keeps each repository's fold with the code it
   * installed, so the first work command after an install folds on from it instead of from the
   * store's first work event (pli_d5b8519c).
   */
  keep(storage: ReadStorage & Pick<ProjectStorage, "paths">): WorkLedgerKeep {
    this.foldToEnd(storage);
    const unkept = this.unkept;
    if (this.last === null) return { unkept, fold: "no_events" };
    if (unkept === 0) return { unkept, fold: "current" };
    return { unkept, fold: this.write(storage.paths.data, this.last) };
  }

  private foldToEnd(storage: ReadStorage): void {
    this.startFromKept(storage);
    this.restartIfReplaced(storage);
    while (this.foldPage(storage));
  }

  /**
   * Starts a read that has folded nothing from the fold kept beside the store. `restartIfReplaced`
   * then checks the event it ends at against the store, as for a fold read in this process.
   */
  private startFromKept(storage: ReadStorage): void {
    if (this.last !== null || this.seq !== 0 || storage.paths === undefined) return;
    const kept = readWorkLedgerFoldFile(storage.paths.data);
    if (kept === null) return;
    this.ledger = kept.ledger;
    this.seq = kept.seq;
    this.last = { eventId: kept.eventId, eventHash: kept.eventHash };
    this.unkept = 0;
  }

  /** Keeps this read's fold beside a store it may write once it has folded enough past the last. */
  private keepIfDue(storage: ReadStorage): void {
    if (this.unkept < KEEP_AFTER_EVENTS || this.last === null) return;
    if (storage.paths === undefined || storage.readOnly === true) return;
    // A fold that could not be kept is folded again by the next process, and the write notes why
    // beside the store for the owner's attention; no read depends on it, and it never throws.
    this.write(storage.paths.data, this.last);
  }

  /** Keeps this read's fold; a read tries again only once it has read as much past it again. */
  private write(
    dataDirectory: string,
    last: { eventId: string; eventHash: string },
  ): KeptFoldWrite {
    const written = writeWorkLedgerFoldFile(dataDirectory, {
      ledger: this.ledger,
      seq: this.seq,
      ...last,
    });
    this.unkept = 0;
    return written;
  }

  private restartIfReplaced(storage: ReadStorage): void {
    const head = storage.events.latest()?.seq ?? 0;
    const kept = this.last === null ? null : storage.events.get(this.last.eventId);
    const replaced =
      this.last !== null && (kept?.seq !== this.seq || kept?.eventHash !== this.last.eventHash);
    if (head < this.seq || replaced) {
      this.ledger = EMPTY_WORK_LEDGER;
      this.seq = 0;
      this.last = null;
      this.unkept = 0;
    }
  }

  /** Folds the next page; true when a full page was read, so more may follow. */
  private foldPage(storage: ReadStorage): boolean {
    const page = storage.events.list({
      afterSeq: this.seq,
      limit: PAGE,
      types: WORK_LEDGER_EVENT_TYPES,
    });
    if (page.length === 0) return false;
    this.ledger = foldWorkLedger(
      page.map(({ type, payload }) => ({ type, payload }) as unknown as WorkLedgerEvent),
      this.ledger,
    );
    const newest = page.at(-1)!;
    this.seq = newest.seq;
    this.last =
      typeof newest.eventId === "string" && typeof newest.eventHash === "string"
        ? { eventId: newest.eventId, eventHash: newest.eventHash }
        : null;
    this.unkept += page.length;
    return page.length === PAGE;
  }
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

const reads = new WeakMap<object, WorkLedgerRead>();
/**
 * The read of each store this process opened, by its data directory. Every hook opens a fresh
 * handle, so a read kept per handle folded the whole ledger again each time: on 2026-12-04 that
 * took 1.1 to 1.5 s of synchronous work on every tool call. A long-lived context server now reads
 * only the events written since. Events are append-only and every read starts from what is
 * committed, so a read kept across handles stays exact.
 */
const readsByStore = new Map<string, WorkLedgerRead>();

/** The ledger of this store. */
export function readWorkLedger(
  storage: ReadStorage,
  read: WorkLedgerRead = readOf(storage),
): WorkLedger {
  return read.of(storage);
}

/**
 * The ledger of this store, or null when `deadlineMs` passed before it was read to the end. It
 * never holds the event loop for more than one page, and what it folded counts for the store's
 * next read in this process, so reads that each run out of time still finish it together.
 */
export function readWorkLedgerWithin(
  storage: ReadStorage,
  deadlineMs: number,
  read: WorkLedgerRead = readOf(storage),
): Promise<WorkLedger | null> {
  return read.within(storage, deadlineMs);
}

/** Keeps the fold of this store's work ledger beside it now (see WorkLedgerRead.keep). */
export function keepWorkLedgerFold(
  storage: ReadStorage & Pick<ProjectStorage, "paths">,
  read: WorkLedgerRead = readOf(storage),
): WorkLedgerKeep {
  return read.keep(storage);
}

/** The read this process keeps of this store. */
export function readOf(storage: ReadStorage): WorkLedgerRead {
  const store = storage.paths?.data;
  if (store !== undefined) {
    const known = readsByStore.get(store) ?? new WorkLedgerRead();
    readsByStore.set(store, known);
    return known;
  }
  const known = reads.get(storage.events) ?? new WorkLedgerRead();
  reads.set(storage.events, known);
  return known;
}
