import type { DetachedRunRecordUnreadableAttentionItemV1 } from "@lervo/application-contract";

import type { DetachedRunFailure, DetachedRunReading } from "@lervo/repository-knowledge-runtime";
import { KNOWLEDGE_RESIDENT_ACTOR } from "./knowledge-resident-actor.js";

type Worker = DetachedRunRecordUnreadableAttentionItemV1["worker"];

/** Each worker as the report names it, and what runs it next, for the item's instruction. */
const WORKER: Record<Worker, { actor: string; nextRun: string }> = {
  knowledge_observer: { actor: "knowledge observer", nextRun: "the next Stop" },
  turn_settlement: {
    actor: "turn settlement worker",
    nextRun: "the next prompt, session start, or Stop while a turn waits",
  },
  owner_turn_work: {
    actor: KNOWLEDGE_RESIDENT_ACTOR,
    nextRun: "the next cycle",
  },
  knowledge_lifecycle_recording: {
    actor: KNOWLEDGE_RESIDENT_ACTOR,
    nextRun: "the next recording of the knowledge lifecycle",
  },
};

/**
 * The failing steps of a worker's reading, or one item that says its record does not read: whether
 * the worker is failing is then unknown, never none (pli_5b5e70e6). The worker's next run that keeps
 * an outcome replaces the record, which removes the item.
 */
export function detachedRunFailuresOf<Step extends string, Item>(
  worker: Worker,
  reading: DetachedRunReading<Step> | null | undefined,
  items: (failures: readonly DetachedRunFailure<Step>[]) => Item[],
): (Item | DetachedRunRecordUnreadableAttentionItemV1)[] {
  if (reading === null || reading === undefined) return [];
  if (reading.status === "read") return items(reading.failures);
  const item: DetachedRunRecordUnreadableAttentionItemV1 = {
    schemaVersion: 1,
    kind: "detached_run_record_unreadable",
    itemId: `detached_run_record_unreadable:${worker}`,
    state: "observed",
    worker,
    path: reading.path,
    reason: reading.reason,
    actionOwner: "agent",
    requiresUserAction: false,
    blocking: false,
    instruction:
      `The ${WORKER[worker].actor}'s failure record ${reading.path} does not read (${reading.reason}), ` +
      `so whether it is failing is unknown. Its run at ${WORKER[worker].nextRun} replaces the record; ` +
      `a record that keeps failing to read is a defect of the module that writes it.`,
  };
  return [item];
}

/** The worker's next run replaces the record; nobody waits on the item. */
export function detachedRunRecordStep(item: DetachedRunRecordUnreadableAttentionItemV1) {
  return {
    actor: WORKER[item.worker].actor,
    waitingSince: null,
    recommendation: `Let its next run replace ${item.path}; if it keeps failing to read, fix the module that writes it`,
  };
}
