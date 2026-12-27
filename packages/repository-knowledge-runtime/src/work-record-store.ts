import {
  type EventDraftV22,
  workOriginEventSchemaVersion,
  workRecordEventSchemaVersion,
  writerEventSchemaVersion,
} from "@lervo/event-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  OWNER,
  sha256,
  type WorkLedger,
  type WorkLedgerEvent,
  type WorkMove,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import { readOf, readWorkLedger, type WorkLedgerRead } from "./work-ledger-read.js";

/**
 * ADR-0700: work records in the project's event store. A move is decided and written in one
 * transaction, so it is always decided from the latest copy: of two processes that move one record,
 * the second sees what the first did. How the ledger is read is work-ledger-read's; it is named here
 * too for the callers that read it from here.
 */
export {
  readWorkLedger,
  readWorkLedgerWithin,
  WORK_LEDGER_EVENT_TYPES,
  WorkLedgerRead,
} from "./work-ledger-read.js";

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
function asLervoPartyReadersKnow(event: WorkLedgerEvent): WorkLedgerEvent {
  if (event.type !== "plan.work.changed" || event.payload.by.kind !== "lervo") return event;
  return { ...event, payload: { ...event.payload, by: OWNER } };
}

/**
 * A changed record as a repository whose writers may not know a record's origin writes it: without
 * that origin. A release that reads 29 or less validates a record against a schema with no origin,
 * and its every move rewrites the whole record, so it could move none of these records (ADR-0882).
 */
function asOriginReadersKnow(event: WorkLedgerEvent): WorkLedgerEvent {
  if (event.type !== "plan.work.changed" || event.payload.record.origin === undefined) return event;
  const { origin: _origin, ...record } = event.payload.record;
  return { ...event, payload: { ...event.payload, record } };
}

/** The move's events as the repository's writer version lets them be written. */
function asReadersKnow(events: readonly WorkLedgerEvent[], writable: number): WorkLedgerEvent[] {
  return events.map((event) => {
    const party =
      writable >= LERVO_PARTY_EVENT_SCHEMA_VERSION ? event : asLervoPartyReadersKnow(event);
    return writable >= workOriginEventSchemaVersion ? party : asOriginReadersKnow(party);
  });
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

/** Refuses a store that does not write work records yet, before anything else is asked of a move. */
function requireWorkRecords(storage: ProjectStorage): void {
  if (writerEventSchemaVersion(storage.writableEventSchemaVersion) < workRecordEventSchemaVersion)
    throw new WorkRecordsInactiveError();
}

/** The ledger a move is decided from, in a store that writes work records. */
export function readActiveWorkLedger(storage: ProjectStorage): WorkLedger {
  requireWorkRecords(storage);
  return readWorkLedger(storage);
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

/**
 * A record is a plan item too: the item opens with its first change and closes with its last.
 * `ledger` is the work ledger read under the store's write lock, whose fold holds the plan items, so
 * whether the item exists is one lookup there and no plan read is made under the lock.
 */
export function workPlanItemEvents(
  storage: ProjectStorage,
  ledger: Pick<WorkLedger, "planItems">,
  record: WorkRecord,
  changeEventId: string,
  now: string,
): EventDraftV22[] {
  const events: EventDraftV22[] = [];
  if (record.revision === 1 && !ledger.planItems.has(record.itemId))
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
 * a wait's runner, folds every work event since the fold kept beside the store, or every one when
 * there is none. On 2026-12-08 the whole history took 2.2 s of CPU and 4 to 7.5 s on a loaded host.
 * Done under the lock, it held the store's write lock past the 5 s that every other writer waits,
 * and the resident's save of a turn's end failed with `database is locked` (pli_873e1cb3).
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
  requireWorkRecords(storage);
  const read = input.read ?? readOf(storage);
  read.of(storage);
  return storage.events.transact((transaction) => {
    const ledger = read.ofUnderLock(storage);
    const decided = decide(ledger);
    if (!decided.ok) return decided;
    const move = {
      ...decided,
      events: asReadersKnow(
        decided.events,
        writerEventSchemaVersion(storage.writableEventSchemaVersion),
      ),
    };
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
      for (const event of workPlanItemEvents(
        storage,
        ledger,
        payload.record,
        draft.eventId,
        input.now,
      ))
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
