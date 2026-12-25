import type {
  KnowledgeConvergenceInput,
  KnowledgeConvergenceStageResult,
} from "@lervo/repository-knowledge";

import { obligationParkedSources, readmittedByCurrentLogic } from "./convergence-parking.js";
import { convergenceSourceObservation } from "./source-observation.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import { completeConvergenceStage } from "./stage-receipt.js";

/**
 * ADR-0920, ADR-0952: new logic requeues a parked stall at the stage that settled it, lifecycle
 * verification, which cannot normalize. When earlier logic parked documents because verification or
 * the answer contract refused them, the obligation goes back to generation. The entries are dropped
 * here, so it goes back once.
 */
export async function reopenRefusedDocuments(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
): Promise<KnowledgeConvergenceStageResult | null> {
  const readmitted = readmittedByCurrentLogic(state);
  if (readmitted.length === 0) return null;
  return completeConvergenceStage({
    sources: convergenceSourceObservation(context),
    artifacts: context.storage.artifacts,
    state,
    stage: "lifecycle_verification",
    nextStage: "normalization_generation",
    stageData: { parkedSources: obligationParkedSources(state) },
    proof: {
      status: "refusal_parking_reopened",
      readmitted: readmitted.map(({ path, contentHash, verification, answer }) => ({
        path,
        contentHash,
        ...(verification === undefined ? {} : { verification }),
        ...(answer === undefined ? {} : { answer }),
      })),
    },
  });
}
