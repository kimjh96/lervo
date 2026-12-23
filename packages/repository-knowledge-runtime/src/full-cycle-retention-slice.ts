import { withProcessCostScope } from "@lervo/repository-knowledge";

import { recordCasRetentionFailure } from "./cas-retention-observation.js";
import { runCasRetentionSlice } from "./cas-retention-slice.js";
import { fullCycleAdmissionDirectory } from "./full-cycle-admission.js";
import type { workerCycleBoundaries } from "./worker-cycle-boundaries.js";
import type { KnowledgeWorkerCycleInput } from "./worker-cycle-contract.js";

/**
 * The retention slice of a full worker cycle. It stops between items for live work or a waiting
 * repository, and each time it asks, the cycle has passed a boundary.
 */
export async function fullCycleRetentionSlice(
  input: KnowledgeWorkerCycleInput,
  liveWorkPending: () => Promise<boolean>,
  signal: AbortSignal,
  at: ReturnType<typeof workerCycleBoundaries>["at"],
): Promise<void> {
  await withProcessCostScope("artifact_retention", () =>
    runCasRetentionSlice({
      storage: input.storage,
      directory: fullCycleAdmissionDirectory(input.admissionDirectory),
      shouldYield: at(
        async () =>
          signal.aborted || (await liveWorkPending()) || ((await input.shouldYield?.()) ?? false),
      ),
    }),
  ).catch((error: unknown) => recordCasRetentionFailure(input.storage, error));
}
