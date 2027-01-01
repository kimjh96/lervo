import type { ProjectStorage } from "@lervo/project-storage";
import {
  uncountedConvergenceStatus,
  type KnowledgeConvergenceStatus,
} from "@lervo/repository-knowledge";

import { convergenceReplayCache } from "./convergence-replay-cache.js";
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

const MAXIMUM_REPLAYED_REPOSITORIES = 64;
const replays = convergenceReplayCache(MAXIMUM_REPLAYED_REPOSITORIES);

/**
 * Reads the convergence state again between full cycles. A cycle records its state once its
 * convergence turn ends, and the next one can wait for other repositories longer than that record is
 * valid, although the queue that holds the state stays readable. Only the debt counts need a
 * repository scan, so the debt now is unknown and the last count stands beside it (ADR-1213).
 *
 * It writes nothing. The queue stays readable while a cycle is stuck, so the observation is as old
 * as `movedAt`, when the resident last moved: a stuck cycle leaves it to expire, and a cycle that
 * waits its turn does not. Null without a valid recorded observation. Without proof that the
 * resident moved, or with a queue that cannot be read, the recorded one is returned, whose own age
 * then says how old it is.
 */
export async function reobserveConvergence(
  checkoutStorage: ProjectStorage,
  movedAt: Date | null,
  now = new Date(),
): Promise<ConvergenceReobservation | null> {
  const root = checkoutStorage.paths.repositoryRoot;
  const recorded = await readMaintenanceObservation(root, checkoutStorage.manifest.projectId);
  if (recorded === null) return null;
  const last = {
    observedAt: recorded.observedAt,
    scannedAt: recorded.observedAt,
    status: recorded.status,
  };
  if (movedAt === null || movedAt.getTime() <= Date.parse(recorded.observedAt)) return last;
  try {
    const storage = await knowledgeStoreViewInspectionStorage(checkoutStorage);
    const transaction = await materializationTransactionState(storage.paths.repositoryRoot);
    const rows = replays.rows(root, storage.events);
    const replay = () => rows;
    const status =
      transaction === "clear"
        ? await convergenceQueueStatus(
            storage,
            uncountedConvergenceStatus(storage.events, recorded),
            replay,
            now,
          )
        : transaction === "busy"
          ? convergenceMaterializationBusyStatus(storage, replay)
          : convergenceRecoveryStatus(storage, replay);
    return { observedAt: movedAt.toISOString(), scannedAt: recorded.observedAt, status };
  } catch {
    return last;
  }
}
