// ADR-0747: the work records a promise in a turn's last message may be covered by, as the knowledge
// resident and a later `Stop` read them when they judge a turn after it ended. A turn is judged
// against the records open when it ended, so a record closed since, often because the promised step
// was done, still covers the promise. A record closes once, and its last change is when it closed.
// A turn's entry names its agent but not its conversation, so every record the agent holds or gave
// out, in any conversation, is read. Records opened since the turn ended are read too: they can only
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

/**
 * Whose move a record of the agent is now. The `Stop` reads one conversation's records with the
 * CLI's own wording; this reads every conversation's, so it says only who has the move.
 */
function holder(record: WorkRecord, agentId: string): string {
  if (record.worker.agentId !== agentId) return `given to ${record.worker.agentId}`;
  if (record.with.kind === "agent" && record.with.agentId === agentId) return "yours";
  return `with ${partyName(record.with)}`;
}

function agentsRecord(record: WorkRecord, agentId: string): boolean {
  return (
    record.worker.agentId === agentId ||
    (record.requester.kind === "agent" && record.requester.agentId === agentId)
  );
}

function item(record: WorkRecord, state: string): OpenWorkItem {
  return {
    itemId: record.itemId,
    title: record.title,
    doneWhen: turnPromiseDoneWhen(record.doneWhen),
    state,
  };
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
    return [{ ...item(record, "open when the turn ended"), closedAt }];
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
 * The agent's records open when its turn ended at `endedAt`, and those opened since; null when this
 * repository keeps no work records yet, so no promise can have one. A store that cannot be read
 * throws.
 */
export function agentOpenWorkRecords(
  storage: Pick<ProjectStorage, "events" | "writableEventSchemaVersion"> &
    Partial<Pick<ProjectStorage, "paths">>,
  agentId: string,
  endedAt: string,
): OwnerRuleTurnEvidence["openWork"] | null {
  if (writerEventSchemaVersion(storage.writableEventSchemaVersion) < workRecordEventSchemaVersion)
    return null;
  const ledger = readWorkLedger(storage);
  const open = openRecords(ledger).flatMap((record) =>
    agentsRecord(record, agentId) ? [item(record, holder(record, agentId))] : [],
  );
  return workOpenAtTurnEnd(
    [...open, ...workClosedSince(ledger, (record) => agentsRecord(record, agentId), endedAt)],
    endedAt,
  );
}
