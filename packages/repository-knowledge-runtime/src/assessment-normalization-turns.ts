// ADR-0958: how the canonical assessment and normalization of one obligation take turns.
import type {
  KnowledgeConvergenceInput,
  KnowledgeConvergenceStageResult,
} from "@lervo/repository-knowledge";
import type { KnowledgeConvergenceStage } from "@lervo/schemas";

import { canonicalCursor, convergenceAssessmentSources } from "./assessment-scope.js";
import { settledCanonicalPaths } from "./canonical-isolation.js";
import type { ParkedConvergenceSource } from "./convergence-parking.js";
import { convergenceSourceObservation } from "./source-observation.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import { completeConvergenceStage } from "./stage-receipt.js";

/** Why a normalization turn ends without a batch, besides the reasons it would wait for. */
export const NORMALIZATION_TURN_SKIP = {
  noDocumentReady: "no_document_ready",
  documentsHeld: "documents_held",
  /** ADR-1161: enough proposals wait that no session was shown. */
  backlogFull: "proposals_unshown",
} as const;

/** Whether the canonical cursor still has sources to pass. */
export function assessmentRemains(state: KnowledgeConvergenceInput): boolean {
  return canonicalCursor(state) < convergenceAssessmentSources(state).length;
}

/**
 * The sources whose own assessment is still to come. Normalization leaves them alone: a later
 * baseline counts a normalized document as settled, so it would never be assessed.
 */
export function pathsAwaitingAssessment(
  state: KnowledgeConvergenceInput,
  parked: readonly ParkedConvergenceSource[],
): Set<string> {
  const sources = convergenceAssessmentSources(state);
  const settled = settledCanonicalPaths(sources, parked, state);
  return new Set(
    sources
      .slice(canonicalCursor(state))
      .map((source) => source.path)
      .filter((path) => !settled.has(path)),
  );
}

/** The stage after normalization had its turn: the next workset, or `otherwise` when none is left. */
export function stageAfterNormalizationTurn(
  state: KnowledgeConvergenceInput,
  otherwise: KnowledgeConvergenceStage,
): KnowledgeConvergenceStage {
  return assessmentRemains(state) ? "assessment" : otherwise;
}

/**
 * Ends a normalization turn that has no document to work on now and gives the turn to assessment.
 * The proof keeps the reason, and normalization meets it again on its next turn.
 */
export function skipNormalizationTurn(input: {
  context: ConvergenceRuntimeContext;
  state: KnowledgeConvergenceInput;
  parkedSources: ParkedConvergenceSource[];
  reason: string;
  proof?: Record<string, unknown>;
}): Promise<KnowledgeConvergenceStageResult> {
  return completeConvergenceStage({
    sources: convergenceSourceObservation(input.context),
    artifacts: input.context.storage.artifacts,
    state: input.state,
    stage: "normalization_generation",
    nextStage: "assessment",
    stageData: { normalizationBatch: null, parkedSources: input.parkedSources },
    proof: { ...input.proof, status: "turn_skipped", reason: input.reason },
  });
}
