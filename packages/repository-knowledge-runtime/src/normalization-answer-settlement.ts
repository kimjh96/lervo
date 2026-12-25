// How generation goes on when Lervo's answer contract refuses what the provider wrote for a document.
import type {
  DocumentNormalizationAnswerRefusedError,
  KnowledgeConvergenceInput,
  KnowledgeConvergenceStageResult,
} from "@lervo/repository-knowledge";

import { stageAfterNormalizationTurn } from "./assessment-normalization-turns.js";
import {
  normalizationRejections,
  recordNormalizationAnswerRefusal,
} from "./normalization-rejection.js";
import { convergenceSourceObservation } from "./source-observation.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import { completeConvergenceStage } from "./stage-receipt.js";

/**
 * ADR-0952: counts the refusal against its document and generates again. Documents that were never
 * refused come first, so the others go on, and their accepted answers are read from the cache. The
 * refused one regenerates alone with the reason until its bounded attempts run out, and is parked.
 */
export function settleRefusedAnswer(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  refused: DocumentNormalizationAnswerRefusedError,
): Promise<KnowledgeConvergenceStageResult> {
  return completeConvergenceStage({
    sources: convergenceSourceObservation(context),
    artifacts: context.storage.artifacts,
    state,
    stage: "normalization_generation",
    nextStage: stageAfterNormalizationTurn(state, "normalization_generation"),
    stageData: {
      normalizationBatch: null,
      normalizationRejections: recordNormalizationAnswerRefusal(
        normalizationRejections(state),
        refused,
      ),
      normalizationRejected: null,
    },
    proof: {
      status: "answer_refused",
      path: refused.sourcePath,
      contentHash: refused.sourceContentHash,
      reason: refused.message,
    },
  });
}
