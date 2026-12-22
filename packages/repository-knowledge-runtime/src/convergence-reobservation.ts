import type { ProjectStorage } from "@lervo/project-storage";
import {
  resumeKnowledgeConvergenceReplay,
  type KnowledgeConvergenceReplayState,
  type KnowledgeConvergenceStatus,
} from "@lervo/repository-knowledge";

import { knowledgeStoreViewInspectionStorage } from "./knowledge-store-view-inspection.js";
import { readMaintenanceObservation } from "./maintenance-observation.js";
import { materializationTransactionState } from "./materialization-transaction.js";
import {
  convergenceMaterializationBusyStatus,
  convergenceRecoveryStatus,
} from "./recovery-status.js";
import { convergenceQueueStatus } from "./status.js";

/** Convergence as its queue holds it now, and when a full cycle last looked at the repository. */
export interface ConvergenceReobservation {
  observedAt: string;
  /** The last full cycle's record. What changed in the repository since is not in the queue yet. */
  scannedAt: string;
  status: KnowledgeConvergenceStatus;
}

/** ADR-0599: one replay per repository in a long-lived resident process. */
const replays = new Map<string, KnowledgeConvergenceReplayState>();
const MAXIMUM_REPLAYS = 64;

function currentRows(root: string, storage: ProjectStorage) {
  const previous = replays.get(root) ?? null;
  replays.delete(root);
  const { rows, state } = resumeKnowledgeConvergenceReplay(storage.events, previous);
  if (replays.size >= MAXIMUM_REPLAYS) replays.delete(replays.keys().next().value!);
  replays.set(root, state);
  return rows;
}

/**
 * Reads the convergence state again between full cycles. A cycle records its state only when it
 * ends, and it can wait for other repositories longer than that record is valid, although the queue
 * that holds the state stays readable. Only the debt counts need a repository scan, so they stay
 * those of the last cycle.
 *
 * It writes nothing, and only the running resident calls it, so a resident that stopped or hangs
 * leaves the last observation to expire. Null without a valid recorded observation; a queue that
 * cannot be read returns the recorded one, whose own age then says how old it is.
 */
export async function reobserveConvergence(
  checkoutStorage: ProjectStorage,
  now = new Date(),
): Promise<ConvergenceReobservation | null> {
  const root = checkoutStorage.paths.repositoryRoot;
  const recorded = await readMaintenanceObservation(root, checkoutStorage.manifest.projectId);
  if (recorded === null) return null;
  try {
    const storage = await knowledgeStoreViewInspectionStorage(checkoutStorage);
    const transaction = await materializationTransactionState(storage.paths.repositoryRoot);
    const rows = currentRows(root, storage);
    const replay = () => rows;
    const status =
      transaction === "clear"
        ? await convergenceQueueStatus(storage, recorded.status.debtCounts, replay, now)
        : transaction === "busy"
          ? convergenceMaterializationBusyStatus(storage, replay)
          : convergenceRecoveryStatus(storage, replay);
    return { observedAt: now.toISOString(), scannedAt: recorded.observedAt, status };
  } catch {
    return {
      observedAt: recorded.observedAt,
      scannedAt: recorded.observedAt,
      status: recorded.status,
    };
  }
}
