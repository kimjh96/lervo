import {
  processRepositoryKnowledgeJobs,
  withProcessCostScope,
  type RepositoryKnowledgeJobOutcome,
} from "@lervo/repository-knowledge";

import { changeReviewDeferred } from "./change-review-admission.js";
import { createChangeReviewHost } from "./change-review-host.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import type { KnowledgeWorkerCycleInput } from "./worker-cycle-contract.js";

/**
 * Reviews one queued change. `null`: live work or a paused provider leaves the change jobs queued
 * instead of spending their attempts.
 */
export function runChangeReviewStep(
  cycle: Pick<KnowledgeWorkerCycleInput, "storage" | "workerId">,
  context: ConvergenceRuntimeContext,
): Promise<RepositoryKnowledgeJobOutcome[] | null> {
  return withProcessCostScope("change_review", async () =>
    (await changeReviewDeferred(context))
      ? null
      : processRepositoryKnowledgeJobs({
          repositoryRoot: cycle.storage.paths.repositoryRoot,
          events: cycle.storage.events,
          artifacts: cycle.storage.artifacts,
          workerId: cycle.workerId,
          maximumJobs: 1,
          host: createChangeReviewHost(context),
        }),
  );
}
