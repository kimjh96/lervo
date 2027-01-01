// Where a cycle leaves what it found of convergence, for the status and the next start (ADR-1036).
import type { ProjectStorage } from "@lervo/project-storage";
import type { KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";

import type { ConvergenceOwnerVerdict } from "./convergence-owner-verdict.js";
import { recordMaintenanceObservation } from "./maintenance-observation.js";
import { withNormalizationBacklog } from "./normalization-backlog.js";
import { withStopCauseStatus } from "./stage-failure-cause.js";

/**
 * Records what the cycle found of convergence, as soon as it is known: a cycle that gives way or
 * fails in a later step has still looked at the repository. ADR-0562 section 3: the recorded stop
 * names its cause, such as the failed verification command.
 */
export async function recordConvergence(
  storage: ProjectStorage,
  owner: ConvergenceOwnerVerdict | null,
  convergence: KnowledgeConvergenceStatus,
): Promise<KnowledgeConvergenceStatus> {
  await recordMaintenanceObservation({
    root: storage.paths.repositoryRoot,
    projectId: storage.manifest.projectId,
    status: await withNormalizationBacklog(
      storage,
      await withStopCauseStatus(storage, convergence),
    ),
    owner,
    source: "worker",
  });
  return convergence;
}
