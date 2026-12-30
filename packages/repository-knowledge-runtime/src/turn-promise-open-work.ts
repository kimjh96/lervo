// ADR-0747: the work records a promise in a turn's last message may be covered by, as the knowledge
// resident and a later `Stop` read them when they judge a turn after it ended. A turn is judged
// against the records open when it ended, so a record closed since, often because the promised step
// was done, still covers the promise. A record closes once, and its last change is when it closed.
// Every record the agent holds or gave out, in any conversation, is read: a promise is covered
// wherever its record is (ADR-1118). The records of other agents are read beside them, for a message
// that names one (ADR-1131). Records opened since the turn ended are read too: they can only
// cover a promise that has a record now.
import { workRecordEventSchemaVersion, writerEventSchemaVersion } from "@lervo/event-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  changedSince,
  openRecords,
  partyName,
  turnPromiseDoneWhen,
  type OwnerRuleTurnEvidence,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import { readWorkLedger } from "./work-record-store.js";

type OpenWorkItem = OwnerRuleTurnEvidence["openWork"][number];

/** A record a promise may be judged against, with when it closed if it is no longer open. */
export type TurnPromiseWorkItem = OpenWorkItem & { closedAt?: string };

/** Whose move a record of the agent is now, for a reader outside its conversation. */
function holder(record: WorkRecord, agentId: string): string {
  if (record.worker.agentId !== agentId) return `given to ${record.worker.agentId}`;
  if (record.with.kind === "agent" && record.with.agentId === agentId) return "yours";
  return `with ${partyName(record.with)}`;
}

/** Who holds a record of other agents alone, and whose move it is now. */
function otherHolder(record: WorkRecord): string {
  const held = `held by ${partyName(record.worker)}`;
  const { worker, with: mover } = record;
  return mover.kind === "agent" && mover.agentId === worker.agentId
    ? held
    : `${held}, with ${partyName(mover)}`;
}

function agentsRecord(record: WorkRecord, agentId: string): boolean {
  return (
    record.worker.agentId === agentId ||
    (record.requester.kind === "agent" && record.requester.agentId === agentId)
  );
}

/** Whether the agent holds or gave out `record` in `conversationId`; every record is, for null. */
function ofConversation(record: WorkRecord, agentId: string, conversationId: string | null) {
  return (
    conversationId === null ||
    [record.worker, record.requester].some(
      (party) =>
        party.kind === "agent" && party.agentId === agentId && party.workspaceId === conversationId,
    )
  );
}

function item(record: WorkRecord, state: string, changedAt: string | undefined): OpenWorkItem {
  return {
    itemId: record.itemId,
    title: record.title,
    doneWhen: turnPromiseDoneWhen(record.doneWhen),
    state,
    ...(changedAt === undefined ? {} : { changedAt }),
  };
}

const PAGE = 500;
/** The changes that can bring an agent a record, or words, that a judgment before them did not read. */
const BRINGS = new Set(["handed", "asked"]);

/**
 * The sequence of the store's last work change, by which the records a judgment read are told; 0
 * for none yet, and null for a store that cannot list its newest events.
 */
export function lastWorkChange(storage: Pick<ProjectStorage, "events">): number | null {
  const newest = storage.events.listNewestFirst?.({ types: ["plan.work.changed"], limit: 1 });
  return newest === undefined ? null : (newest[0]?.seq ?? 0);
}

/**
 * The records the agent did not have at `through`, as they are now: those opened since, handed over
 * since, or asked about in new words, and not cancelled. Only the changes since are read, never the
 * ledger, so a tool call can ask it, and its cost is what changed.
 */
export function workBroughtSince(
  storage: Pick<ProjectStorage, "events">,
  agentId: string,
  through: number,
): OpenWorkItem[] {
  const brought = new Set<string>();
  const latest = new Map<string, { record: WorkRecord; at: string }>();
  for (let afterSeq = through; ;) {
    const events = storage.events.list({ types: ["plan.work.changed"], afterSeq, limit: PAGE });
    for (const event of events) {
      const { record, cause } = event.payload as unknown as { record: WorkRecord; cause: string };
      latest.set(record.itemId, { record, at: event.occurredAt });
      if ((record.revision === 1 || BRINGS.has(cause)) && agentsRecord(record, agentId))
        brought.add(record.itemId);
    }
    if (events.length < PAGE) break;
    afterSeq = events.at(-1)!.seq;
  }
  return [...brought].flatMap((itemId) => {
    const { record, at } = latest.get(itemId)!;
    if (record.state === "cancelled") return [];
    const state = record.state === "open" ? holder(record, agentId) : "finished since";
    return [item(record, state, at)];
  });
}

/** The records `read` selects that closed after `since`, each with when it closed. */
export function workClosedSince(
  ledger: Pick<WorkLedger, "records" | "changedAt">,
  read: (record: WorkRecord) => boolean,
  since: string,
): (TurnPromiseWorkItem & { closedAt: string })[] {
  const after = Date.parse(since);
  if (Number.isNaN(after)) return [];
  // The ledger keeps ISO times, so the time is read in that form; each is then compared as a time.
  return changedSince(ledger, new Date(after).toISOString()).flatMap(([itemId, closedAt]) => {
    if (!(Date.parse(closedAt) > after)) return [];
    const record = ledger.records.get(itemId);
    if (record === undefined || record.state === "open" || !read(record)) return [];
    return [{ ...item(record, "open when the turn ended", closedAt), closedAt }];
  });
}

/** Keeps the records of `work` that were open when a turn ended at `endedAt`, as judgment reads them. */
export function workOpenAtTurnEnd(
  work: readonly TurnPromiseWorkItem[],
  endedAt: string | null,
): OwnerRuleTurnEvidence["openWork"] {
  return work.flatMap(({ closedAt, ...record }) =>
    closedAt === undefined || (endedAt !== null && Date.parse(closedAt) > Date.parse(endedAt))
      ? [record]
      : [],
  );
}

/**
 * The agent's open records in every conversation, then other agents' own, each with those closed
 * after `since` when it is given. One of another conversation than `conversationId` is marked
 * `elsewhere`; none of the agent's is for null, when the conversation is not known. Those of other
 * agents are marked `others` as well.
 */
export function agentWorkRecords(
  ledger: WorkLedger,
  agentId: string,
  since: string | null,
  conversationId: string | null,
): TurnPromiseWorkItem[] {
  const ours = (record: WorkRecord) => agentsRecord(record, agentId);
  const records: TurnPromiseWorkItem[] = [
    ...openRecords(ledger).map((record) =>
      item(
        record,
        ours(record) ? holder(record, agentId) : otherHolder(record),
        ledger.changedAt.get(record.itemId),
      ),
    ),
    ...(since === null ? [] : workClosedSince(ledger, () => true, since)),
  ];
  const own: TurnPromiseWorkItem[] = [];
  const others: TurnPromiseWorkItem[] = [];
  for (const read of records) {
    const record = ledger.records.get(read.itemId)!;
    if (!ours(record)) others.push({ ...read, elsewhere: true, others: true });
    else if (ofConversation(record, agentId, conversationId)) own.push(read);
    else own.push({ ...read, elsewhere: true });
  }
  return [...own, ...others];
}

/** The records a promise is judged with, and the last work change of the store they hold. */
export interface TurnPromiseRecords {
  openWork: OwnerRuleTurnEvidence["openWork"];
  /** Null when the store cannot tell it: no record can then be told as brought since. */
  through: number | null;
}

/**
 * The agent's records open when its turn ended at `endedAt`, and those opened since; null when this
 * repository keeps no work records yet, so no promise can have one. A store that cannot be read
 * throws.
 */
export function agentOpenWorkRecords(
  storage: Pick<ProjectStorage, "events" | "writableEventSchemaVersion"> &
    Partial<Pick<ProjectStorage, "paths">>,
  agentId: string,
  endedAt: string,
  conversationId: string | null,
): TurnPromiseRecords | null {
  if (writerEventSchemaVersion(storage.writableEventSchemaVersion) < workRecordEventSchemaVersion)
    return null;
  // Read before the records, so a record opened between the two reads as brought since.
  const through = lastWorkChange(storage);
  const records = agentWorkRecords(readWorkLedger(storage), agentId, endedAt, conversationId);
  return { openWork: workOpenAtTurnEnd(records, endedAt), through };
}
