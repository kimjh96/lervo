import {
  writerEventSchemaVersion,
  knowledgeConvergenceEventSchemaVersion,
} from "@lervo/event-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  replayKnowledgeConvergence,
  type KnowledgeConvergenceReplay,
  type KnowledgeConvergenceStatus,
} from "@lervo/repository-knowledge";

import { KNOWLEDGE_MATERIALIZATION_RECOVERY_COMMAND } from "./materialization-transaction.js";

/** The status while a materialization journal is open: its stage rows, and the last currency. */
function openJournalStatus(
  storage: ProjectStorage,
  replay: KnowledgeConvergenceReplay = () => replayKnowledgeConvergence(storage.events),
): Omit<KnowledgeConvergenceStatus, "state" | "reason"> {
  const rows = replay();
  const active = rows.filter((row) => row.outcome === null);
  const current = rows.findLast((row) => row.outcome?.payload.terminalState === "current")?.outcome;
  return {
    transport:
      writerEventSchemaVersion(storage.writableEventSchemaVersion) <
      knowledgeConvergenceEventSchemaVersion
        ? "reader_transition_required"
        : "ready",
    debtCounts: null,
    outstanding: Math.max(1, active.length),
    oldestAgeMilliseconds: active[0]
      ? Math.max(0, Date.now() - Date.parse(active[0].baseline.occurredAt))
      : null,
    activeStage: active[0]?.latest?.payload.stage ?? null,
    lastVerifiedCurrency: current
      ? {
          obligationId: current.payload.obligationId,
          snapshotHash: current.payload.snapshotHash,
          resolvedAt: current.payload.resolvedAt,
        }
      : null,
  };
}

/**
 * A durable apply journal owns recovery before a stable full scan exists; unknown debt is never
 * zero. The status names the one owner command that resolves the interrupted journal.
 */
export function convergenceRecoveryStatus(
  storage: ProjectStorage,
  replay?: KnowledgeConvergenceReplay,
): KnowledgeConvergenceStatus {
  return {
    ...openJournalStatus(storage, replay),
    state: "recovery_required",
    reason: "knowledge_recovery_required",
    recoveryCommand: KNOWLEDGE_MATERIALIZATION_RECOVERY_COMMAND,
  };
}

/**
 * The status while another running process writes knowledge (#836): the write is in progress and
 * settles on its own, so it is no stop and names no recovery command. Debt is unknown until it
 * settles, so it is never reported as zero.
 */
export function convergenceMaterializationBusyStatus(
  storage: ProjectStorage,
  replay?: KnowledgeConvergenceReplay,
): KnowledgeConvergenceStatus {
  return {
    ...openJournalStatus(storage, replay),
    state: "running",
    reason: "knowledge_materialization_busy",
  };
}
