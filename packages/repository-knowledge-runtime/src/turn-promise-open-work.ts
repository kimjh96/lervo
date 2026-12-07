// ADR-0747: the open work records a promise in a turn's last message may be covered by, as the
// knowledge resident reads them when it judges a turn its `Stop` left unchecked. A turn's entry
// names its agent but not its conversation, so every open record the agent holds or gave out, in
// any conversation, is read: a wider set can only cover more promises, never hold one wrongly.
import { workRecordEventSchemaVersion } from "@lervo/event-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  turnPromiseDoneWhen,
  type OwnerRuleTurnEvidence,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import { readWorkLedger } from "./work-record-store.js";

/**
 * Whose move a record of the agent is now. The `Stop` reads one conversation's records with the
 * CLI's own wording; this reads every conversation's, so it says only who has the move.
 */
function holder(record: WorkRecord, agentId: string): string {
  if (record.worker.agentId !== agentId) return `given to ${record.worker.agentId}`;
  if (record.with.kind === "owner") return "with the owner";
  return record.with.agentId === agentId ? "yours" : `with ${record.with.agentId}`;
}

/**
 * The agent's open records, or null when this repository keeps no work records yet, so no promise
 * can have one. A store that cannot be read throws.
 */
export function agentOpenWorkRecords(
  storage: Pick<ProjectStorage, "events" | "writableEventSchemaVersion"> &
    Partial<Pick<ProjectStorage, "paths">>,
  agentId: string,
): OwnerRuleTurnEvidence["openWork"] | null {
  if ((storage.writableEventSchemaVersion ?? 1) < workRecordEventSchemaVersion) return null;
  return [...readWorkLedger(storage).records.values()].flatMap((record) => {
    if (record.state !== "open") return [];
    const holds = record.worker.agentId === agentId;
    const gave = record.requester.kind === "agent" && record.requester.agentId === agentId;
    if (!holds && !gave) return [];
    return [
      {
        itemId: record.itemId,
        title: record.title,
        doneWhen: turnPromiseDoneWhen(record.doneWhen),
        state: holder(record, agentId),
      },
    ];
  });
}
