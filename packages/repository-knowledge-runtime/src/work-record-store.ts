import { workRecordEventSchemaVersion, type EventDraftV22 } from "@lervo/event-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  OWNER,
  sha256,
  type WorkLedger,
  type WorkLedgerEvent,
  type WorkMove,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import { readPlanLedger } from "./plan-ledger-store.js";

/**
 * ADR-0700: work records in the project's event store. A move is decided and written in one
 * transaction, so it is always decided from the latest copy: of two processes that move one record,
 * the second sees what the first did.
 */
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
 * The oldest event schema whose every reader knows the Lervo party. Lervo party readers shipped in
 * 0.91.0 and schema 24 readers in 0.93.0, so a repository writing 24 or later can roll back only to
 * a release that reads a change or a record of Lervo's (ADR-0759).
 */
export const LERVO_PARTY_EVENT_SCHEMA_VERSION = 24;

/**
 * A change by Lervo as a repository whose readers may not know the Lervo party records it: by the
 * owner, as every change of Lervo's own looks was before pli_28645ebe. Only the change's author is
 * so written; a record Lervo requests or holds waits for those readers (ADR-0726 decision 4).
 */
function asReadersKnow(event: WorkLedgerEvent): WorkLedgerEvent {
  if (event.type !== "plan.work.changed" || event.payload.by.kind !== "lervo") return event;
  return { ...event, payload: { ...event.payload, by: OWNER } };
}

export class WorkRecordsInactiveError extends Error {
  readonly code = "work_inactive";

  constructor() {
    super(
      "Work records are schema 22 events, which this repository activates once every reader supports them (`lervo upgrade`).",
    );
    this.name = "WorkRecordsInactiveError";
  }
}

/** The ledger as it was last read, and the event it was read up to; a caller keeps it. */
export class WorkLedgerRead {
  private ledger: WorkLedger = EMPTY_WORK_LEDGER;
  private seq = 0;
  /**
   * The last event folded, by which a store recreated at the same place is told apart. Its hash
   * chains every event before it, so a store with another history never matches.
   */
  private last: { eventId: string; eventHash: string } | null = null;

  /**
   * Reads what is new, or all of it when the store is not the one that was read before: its head
   * is behind, or the last event folded is no longer where it was.
   */
  of(storage: Pick<ProjectStorage, "events">): WorkLedger {
    this.restartIfReplaced(storage);
    while (this.foldPage(storage));
    return this.ledger;
  }

  /**
   * Reads as `of` does, but gives the event loop back after every page and stops once
   * `deadlineMs` (on `performance.now()`'s clock) has passed with pages still to read: then it
   * answers null, and the pages it folded stay for the next read. A process's first read folds the
   * whole history, about 1 s of synchronous work on the owner's store with 31,682 work events and
   * 17 to 40 s on a contended host, which no budget could cut short (pli_c65a9dd1).
   */
  async within(
    storage: Pick<ProjectStorage, "events">,
    deadlineMs: number,
  ): Promise<WorkLedger | null> {
    this.restartIfReplaced(storage);
    for (;;) {
      if (!this.foldPage(storage)) return this.ledger;
      await yieldToEventLoop();
      if (performance.now() >= deadlineMs) return null;
      // Another read of this store may have moved on, or found it replaced, while this one waited.
      this.restartIfReplaced(storage);
    }
  }

  private restartIfReplaced(storage: Pick<ProjectStorage, "events">): void {
    const head = storage.events.latest()?.seq ?? 0;
    const kept = this.last === null ? null : storage.events.get(this.last.eventId);
    const replaced =
      this.last !== null && (kept?.seq !== this.seq || kept?.eventHash !== this.last.eventHash);
    if (head < this.seq || replaced) {
      this.ledger = EMPTY_WORK_LEDGER;
      this.seq = 0;
      this.last = null;
    }
  }

  /** Folds the next page; true when a full page was read, so more may follow. */
  private foldPage(storage: Pick<ProjectStorage, "events">): boolean {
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
  storage: Pick<ProjectStorage, "events"> & Partial<Pick<ProjectStorage, "paths">>,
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
  storage: Pick<ProjectStorage, "events"> & Partial<Pick<ProjectStorage, "paths">>,
  deadlineMs: number,
  read: WorkLedgerRead = readOf(storage),
): Promise<WorkLedger | null> {
  return read.within(storage, deadlineMs);
}

function readOf(
  storage: Pick<ProjectStorage, "events"> & Partial<Pick<ProjectStorage, "paths">>,
): WorkLedgerRead {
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

export function workEventDraft(
  storage: ProjectStorage,
  type: EventDraftV22["type"],
  payload: Record<string, unknown>,
  executedBy: string | null = null,
): EventDraftV22 {
  const id = sha256(JSON.stringify([type, payload])).slice(7, 39);
  return {
    eventId: `evt_${id}`,
    projectId: storage.manifest.projectId,
    runId: `run_${id}`,
    // The session that really ran the change, as terminal events name it; its agent is in the payload.
    sessionId: executedBy === null ? `ses_${id}` : `ses_terminal_${executedBy.slice(7, 31)}`,
    type,
    schemaVersion: workRecordEventSchemaVersion,
    occurredAt: String(payload.occurredAt),
    actor: { kind: "system" },
    policyVersion: sha256("lervo.work-records.v1"),
    payload,
  } as EventDraftV22;
}

/** A record is a plan item too: the item opens with its first change and closes with its last. */
export function workPlanItemEvents(
  storage: ProjectStorage,
  record: WorkRecord,
  changeEventId: string,
  now: string,
): EventDraftV22[] {
  const events: EventDraftV22[] = [];
  if (record.revision === 1 && !readPlanLedger(storage).items.has(record.itemId))
    events.push(
      workEventDraft(storage, "plan.item.captured", {
        itemId: record.itemId,
        parentId: record.parentId,
        kind: "plan",
        title: record.title,
        state: "in_progress",
        source: {
          origin: "agent_command",
          provider: null,
          sessionDigest: null,
          transcriptOffset: null,
        },
        occurredAt: now,
      }),
    );
  if (record.state === "done" || record.state === "cancelled")
    events.push(
      workEventDraft(storage, "plan.item.closed", {
        itemId: record.itemId,
        state: record.state,
        reason: record.state === "done" ? "The work was finished." : "The work was dropped.",
        // What ended the work is the change itself; no commit or release is asked for.
        evidence: [{ kind: "event", ref: changeEventId, branch: null }],
        supersededBy: null,
        occurredAt: now,
      }),
    );
  return events;
}

/**
 * Decides a move from the latest copy and writes every event of it, or none.
 *
 * The ledger is folded before the write lock is taken, and under the lock only the events written
 * since are folded. A process that has not read the ledger yet, such as a `lervo work` command or
 * a wait's runner, folds every work event. On 2026-12-08 that took 2.2 s of CPU and 4 to 7.5 s on a
 * loaded host. Done under the lock, it held the store's write lock past the 5 s that every other
 * writer waits, and the resident's save of a turn's end failed with `database is locked`
 * (pli_873e1cb3).
 */
export function moveWork(
  storage: ProjectStorage,
  decide: (ledger: WorkLedger) => WorkMove,
  input: {
    readonly now: string;
    readonly providerSessionDigest?: string | null;
    readonly read?: WorkLedgerRead;
    /** The session the change really ran under, when it is known; only recorded. */
    readonly executedBy?: string | null;
  },
): WorkMove {
  if ((storage.writableEventSchemaVersion ?? 1) < workRecordEventSchemaVersion)
    throw new WorkRecordsInactiveError();
  const read = input.read ?? readOf(storage);
  readWorkLedger(storage, read);
  return storage.events.transact((transaction) => {
    const ledger = readWorkLedger(storage, read);
    const decided = decide(ledger);
    if (!decided.ok) return decided;
    const move =
      (storage.writableEventSchemaVersion ?? 1) >= LERVO_PARTY_EVENT_SCHEMA_VERSION
        ? decided
        : { ...decided, events: decided.events.map(asReadersKnow) };
    for (const { type, payload } of move.events) {
      const called =
        type === "plan.work.called"
          ? { providerSessionDigest: input.providerSessionDigest ?? null }
          : {};
      const draft = workEventDraft(
        storage,
        type,
        { ...payload, ...called, occurredAt: input.now },
        input.executedBy ?? null,
      );
      transaction.append(draft);
      if (type !== "plan.work.changed") continue;
      // A record's plan item closes once: a reviewer's later approval on its closed review closes
      // nothing again (ADR-0771 decision 3).
      if ((ledger.records.get(payload.record.itemId)?.state ?? "open") !== "open") continue;
      for (const event of workPlanItemEvents(storage, payload.record, draft.eventId, input.now))
        transaction.append(event);
    }
    return move;
  });
}

/** Records that a call reached its session. Said twice, it is one event. */
export function recordWorkCalled(
  storage: ProjectStorage,
  call: { readonly itemId: string; readonly revision: number },
  input: { readonly now: string; readonly providerSessionDigest: string },
): void {
  moveWork(
    storage,
    (ledger) => ({
      ok: true,
      itemId: call.itemId,
      events:
        call.revision > (ledger.called.get(call.itemId) ?? 0)
          ? [
              {
                type: "plan.work.called",
                payload: { itemId: call.itemId, revision: call.revision },
              },
            ]
          : [],
    }),
    input,
  );
}
