import type { ProjectStorage } from "@lervo/project-storage";
import {
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  WORK_LEDGER_FOLD_MODULES,
  type WorkLedger,
  type PlanLedgerEvent,
  type WorkLedgerEvent,
} from "@lervo/repository-knowledge";

import {
  keptFoldCode,
  refused,
  type FoldCodeSource,
  type KeptFoldCode,
  type KeptFoldWrite,
} from "./kept-fold-file.js";
import { WORK_LEDGER_FOLDED_EVENT_TYPES } from "./work-ledger-fold-events.js";
import { noteWorkLedgerFold } from "./work-ledger-fold-file.js";
import {
  KEPT_HEAD_READABLE_MS,
  WorkLedgerFoldRows,
  type KeptWorkHead,
} from "./work-ledger-fold-rows.js";

const PAGE = 500;
/**
 * The work events a read folds past the head it read from before it keeps its own: a keep writes
 * only what they changed (ADR-0826), so it costs about what one page of events costs to list.
 */
const KEEP_AFTER_EVENTS = PAGE;
/**
 * A read reads from the newest kept head again once its own is this old, well inside the time its
 * rows stay readable, so a long-lived process never looks up a row another process pruned.
 */
const READ_AGAIN_AFTER_MS = KEPT_HEAD_READABLE_MS / 2;

type ReadStorage = Pick<ProjectStorage, "events"> &
  Partial<Pick<ProjectStorage, "paths" | "readOnly">>;

/**
 * What a keep came to: the work events read past the head kept last, and the fold's write. Without
 * a write it is `current`, nothing was read past the kept head, or `no_events`, the store has no
 * work event to keep a fold of.
 */
export interface WorkLedgerKeep {
  readonly unkept: number;
  readonly fold: KeptFoldWrite | "current" | "no_events";
}

/**
 * The digest of the work ledger's fold rules this bundle was built with, set by
 * `work-ledger-fold-rules.mjs`; code that runs from its modules' own files has none.
 */
declare const __LERVO_WORK_LEDGER_FOLD_RULES__: string;

/**
 * What this process's fold code is known by. The CLI and the terminal hook runtime hold the same
 * rules, so they read and keep one fold, and so does a later release that changed none (ADR-1104).
 */
function foldCode(): FoldCodeSource {
  return {
    modules: WORK_LEDGER_FOLD_MODULES,
    rules:
      typeof __LERVO_WORK_LEDGER_FOLD_RULES__ === "string"
        ? __LERVO_WORK_LEDGER_FOLD_RULES__
        : null,
  };
}

/** Whether `head` names the work event at its place in this store. */
function onChain(storage: ReadStorage, head: KeptWorkHead): boolean {
  const event = storage.events.get(head.eventId);
  return event?.seq === head.seq && event.eventHash === head.eventHash;
}

/**
 * The ledger as it was last read, and the event it was read up to; a caller keeps it. A process's
 * first read of a store starts from the newest head kept beside it, when its code kept one, and
 * looks up rows there by key; every read keeps its own head once it has folded `KEEP_AFTER_EVENTS`
 * past it, so a one-shot command folds only the work events written since (ADR-0826).
 */
export class WorkLedgerRead {
  private ledger: WorkLedger = EMPTY_WORK_LEDGER;
  private seq = 0;
  /**
   * The last event folded, by which a store recreated at the same place is told apart. Its hash
   * chains every event before it, so a store with another history never matches.
   */
  private last: { eventId: string; eventHash: string } | null = null;
  /** The work events folded since the head this read is over. */
  private unkept = 0;
  /** The kept head this read's ledger is over, and when it was read from. */
  private base: { readonly head: KeptWorkHead; readonly at: number } | null = null;
  /** The fold's rows beside the store, or why there are none; opened by the first read. */
  private rows: WorkLedgerFoldRows | KeptFoldWrite | null = null;

  constructor(
    private readonly now: () => number = Date.now,
    /** The code that folds, which names the file its rows are kept in. */
    private readonly code: () => KeptFoldCode | null = () => keptFoldCode(foldCode()),
  ) {}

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
   * a keep, which a read before the lock makes instead.
   */
  ofUnderLock(storage: ReadStorage): WorkLedger {
    this.foldToEnd(storage);
    return this.ledger;
  }

  /**
   * Reads as `of` does, but gives the event loop back after every page and stops once
   * `deadlineMs` (on `performance.now()`'s clock) has passed with pages still to read: then it
   * answers null, and the pages it folded stay for the next read. A process's first read without a
   * kept head folds the whole history, about 1 s of synchronous work on the owner's store with
   * 31,682 work events and 17 to 40 s on a contended host, which no budget could cut short
   * (pli_c65a9dd1).
   */
  async within(storage: ReadStorage, deadlineMs: number): Promise<WorkLedger | null> {
    this.start(storage);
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
   * Reads to the end and keeps a head beside the store whenever it read anything past the last
   * one kept, however little. `lervo upgrade` keeps each repository's head with the code it
   * installed, so the first work command after an install reads from it instead of from the
   * store's first work event (pli_d5b8519c).
   */
  keep(storage: ReadStorage & Pick<ProjectStorage, "paths">): WorkLedgerKeep {
    this.foldToEnd(storage);
    const unkept = this.unkept;
    if (this.last === null) return { unkept, fold: "no_events" };
    if (unkept === 0) return { unkept, fold: "current" };
    return { unkept, fold: this.write(storage) };
  }

  private foldToEnd(storage: ReadStorage): void {
    this.start(storage);
    while (this.foldPage(storage));
  }

  /** Reads from the newest kept head when this read has none, or its own is old or replaced. */
  private start(storage: ReadStorage): void {
    if (this.base !== null && this.now() - this.base.at > READ_AGAIN_AFTER_MS) this.reset();
    this.dropRowsIfReplaced();
    this.restartIfReplaced(storage);
    if (this.last !== null || this.seq !== 0 || storage.paths === undefined) return;
    const rows = this.rowsOf(storage);
    if (!(rows instanceof WorkLedgerFoldRows)) return;
    const newest = rows.newest();
    if (newest !== null && onChain(storage, newest)) this.readFrom(rows, newest);
  }

  private readFrom(rows: WorkLedgerFoldRows, head: KeptWorkHead): void {
    const ledger = rows.ledgerAt(head);
    if (ledger === null) return;
    this.ledger = ledger;
    this.seq = head.seq;
    this.last = { eventId: head.eventId, eventHash: head.eventHash };
    this.unkept = 0;
    this.base = { head, at: this.now() };
  }

  private rowsOf(storage: ReadStorage): WorkLedgerFoldRows | KeptFoldWrite {
    this.rows ??= this.openRows(storage);
    return this.rows;
  }

  private openRows(storage: ReadStorage): WorkLedgerFoldRows | KeptFoldWrite {
    if (storage.paths === undefined) return refused("unwritable", { code: "ENOENT" });
    return WorkLedgerFoldRows.open(storage.paths.data, {
      readOnly: storage.readOnly === true,
      now: this.now,
      code: this.code(),
    });
  }

  /**
   * Closes the rows once the file at the fold's path is no longer the one open, so a keep never
   * says kept of a file no process reads; true when the ledger went with them. A ledger read from
   * kept rows looks its values up there by key, so it is folded again from the store instead of
   * reading closed statements (Bora's review of #1783: the keep was `unencodable`, and every read
   * threw until the read started again).
   */
  private dropRowsIfReplaced(): boolean {
    if (!(this.rows instanceof WorkLedgerFoldRows) || this.rows.inPlace()) return false;
    const fromRows = this.base !== null;
    if (fromRows) this.reset();
    this.rows.close();
    this.rows = null;
    return fromRows;
  }

  /**
   * The rows a keep writes: opened again when opening them was refused before, or when they were
   * opened for a handle that may only read. The handles of one store share this read, so the first
   * one's access must not decide what a later one may keep (pli_dfa45aad). A handle that may only
   * read would open the same rows for reading once more on every keep, so it takes the open ones.
   * Rows open for reading stay when they may not be opened for writing. Replaced ones are not closed here: a ledger given
   * before still looks its values up there, and they go with the last such ledger.
   */
  private keptRowsOf(storage: ReadStorage): WorkLedgerFoldRows | KeptFoldWrite {
    const open = this.rows instanceof WorkLedgerFoldRows ? this.rows : null;
    if (open !== null && (!open.readOnly || storage.readOnly === true)) return open;
    const opened = this.openRows(storage);
    if (open === null || opened instanceof WorkLedgerFoldRows) this.rows = opened;
    return opened;
  }

  /** Keeps a head beside a store it may write once this read has folded enough past its own. */
  private keepIfDue(storage: ReadStorage): void {
    if (this.unkept < KEEP_AFTER_EVENTS || this.last === null) return;
    if (storage.paths === undefined || storage.readOnly === true) return;
    // A fold that could not be kept is folded again by the next process, and the keep notes why
    // beside the store for the owner's attention; no read depends on it, and it never throws.
    this.write(storage);
  }

  /**
   * Keeps this read's head and reads from it, so the changes it folded are rows again. When
   * another process kept a head since, it reads from that one and keeps only what is still past
   * it; one that moves again is left to that process.
   */
  private write(storage: ReadStorage): KeptFoldWrite {
    const data = storage.paths!.data;
    let written = this.writeOnce(storage);
    if (written === "moved") {
      this.reset();
      this.foldToEnd(storage);
      written = this.unkept === 0 ? "kept" : this.writeOnce(storage);
      if (written === "moved") written = refused("busy");
    }
    this.unkept = 0;
    noteWorkLedgerFold(data, written, this.seq);
    return written;
  }

  private writeOnce(storage: ReadStorage): KeptFoldWrite | "moved" {
    // A ledger that went with replaced rows is read again from the store, as a moved head is.
    if (this.dropRowsIfReplaced()) return "moved";
    const rows = this.keptRowsOf(storage);
    if (!(rows instanceof WorkLedgerFoldRows)) return rows;
    const at = { seq: this.seq, ...this.last! };
    const written = rows.keep(this.ledger, this.base?.head ?? null, at, (head) =>
      onChain(storage, head),
    );
    if (written === "kept") this.readFrom(rows, at);
    return written;
  }

  private reset(): void {
    this.ledger = EMPTY_WORK_LEDGER;
    this.seq = 0;
    this.last = null;
    this.unkept = 0;
    this.base = null;
  }

  private restartIfReplaced(storage: ReadStorage): void {
    const head = storage.events.latest()?.seq ?? 0;
    const kept = this.last === null ? null : storage.events.get(this.last.eventId);
    const replaced =
      this.last !== null && (kept?.seq !== this.seq || kept?.eventHash !== this.last.eventHash);
    if (head < this.seq || replaced) this.reset();
  }

  /** Folds the next page; true when a full page was read, so more may follow. */
  private foldPage(storage: ReadStorage): boolean {
    const page = storage.events.list({
      afterSeq: this.seq,
      limit: PAGE,
      types: WORK_LEDGER_FOLDED_EVENT_TYPES,
    });
    if (page.length === 0) return false;
    this.ledger = foldWorkLedger(
      page.map(
        ({ type, payload }) => ({ type, payload }) as unknown as WorkLedgerEvent | PlanLedgerEvent,
      ),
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
