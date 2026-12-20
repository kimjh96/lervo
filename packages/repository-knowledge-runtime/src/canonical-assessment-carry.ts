import {
  canonicalJson,
  type KnowledgeConvergenceBaseline,
  type KnowledgeConvergenceInput,
  type KnowledgeConvergenceStageResult,
} from "@lervo/repository-knowledge";

import type { CanonicalBatch } from "./canonical-review.js";
import { bindsCanonicalBatch, type CanonicalReviewResult } from "./canonical-review-contract.js";
import { convergenceSourceObservation } from "./source-observation.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import { completeConvergenceStage } from "./stage-receipt.js";

/**
 * ADR-0852 §6: the finished assessment a superseded obligation had not used yet. A review that
 * rejects, an integration, an isolation, and a parking all clear `canonicalBatch`, so a batch that
 * is still there was assessed and never settled. One the predecessor carried and never reached is
 * carried on. It goes to the successor only under the same policy, delegation, and historical
 * gaps, and only while every source it judged still has the same bytes in the successor's scope.
 */
export function carriedCanonicalAssessment(
  predecessor: KnowledgeConvergenceInput,
  baseline: KnowledgeConvergenceBaseline,
  scope: readonly { path: string; contentHash: string }[],
): CanonicalBatch | null {
  const value = predecessor.stageData.canonicalBatch ?? predecessor.stageData.carriedAssessment;
  if (value === null || typeof value !== "object") return null;
  const batch = value as CanonicalBatch;
  if (!Array.isArray(batch.sources) || batch.sources.length === 0) return null;
  if (
    predecessor.baseline.policyHash !== baseline.policyHash ||
    predecessor.baseline.delegationHash !== baseline.delegationHash ||
    canonicalJson(predecessor.baseline.historicalEvents) !==
      canonicalJson(baseline.historicalEvents)
  )
    return null;
  const bytes = new Map(scope.map((source) => [source.path, source.contentHash]));
  return batch.sources.every((source) => bytes.get(source.path) === source.contentHash)
    ? batch
    : null;
}

/**
 * ADR-0852 §6: the review approval that goes with a carried assessment. A review that approves
 * keeps `canonicalBatch` and adds `canonicalApproval` until integration, so a predecessor superseded
 * while integration waits hands both on. A predecessor that only carried its batch hands on the
 * approval it carried. The successor's review checks it before settling with it.
 */
export function carriedCanonicalApproval(
  predecessor: KnowledgeConvergenceInput,
): Record<string, unknown> | null {
  const value =
    predecessor.stageData.canonicalBatch == null
      ? predecessor.stageData.carriedApproval
      : predecessor.stageData.canonicalApproval;
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/** An approval a review recorded, with what it was bound to (canonical-review.ts). */
export type CanonicalApproval = CanonicalReviewResult & {
  reviewerAgentId: string;
  delegationHash: string;
  policyHash: string;
};

/**
 * ADR-0852 §6: the carried approval the successor's review may settle with instead of a new call.
 * It must approve exactly this batch's assessment, source bytes, and draft bytes, under the
 * successor's policy and delegation, from a reviewer other than the batch's generator.
 */
export function reusableCarriedApproval(
  state: KnowledgeConvergenceInput,
  batch: CanonicalBatch,
): CanonicalApproval | null {
  const value = state.stageData.carriedApproval;
  if (value === null || typeof value !== "object") return null;
  const approval = value as Partial<CanonicalApproval>;
  return approval.decision === "approve" &&
    typeof approval.reviewerAgentId === "string" &&
    approval.reviewerAgentId !== batch.generatorAgentId &&
    approval.policyHash === state.baseline.policyHash &&
    approval.delegationHash === state.baseline.delegationHash &&
    bindsCanonicalBatch(approval, batch)
    ? (approval as CanonicalApproval)
    : null;
}

/** ADR-0852 §6: an assessment the stage makes or skips uses neither carried value again. */
export const clearedCarry = { carriedAssessment: null, carriedApproval: null } as const;

/** Everything an assessment call reads besides its prompt, as the batch records it. */
export type CanonicalAssessmentInput = {
  [
    Key in "sources" | "sourceFacts" | "context" | "contextSkips" | "documentLayout"
  ]: CanonicalBatch[Key];
};

/**
 * ADR-0852 §6: the carried assessment the workset may settle with instead of a new call. It must
 * have judged exactly this input: the same sources with the same bytes in the same order, the same
 * source facts, the same canonical context, and the same layout guidance. A workset with review
 * feedback to answer is assessed again, because the carried assessment never saw that feedback.
 */
export function reusableCarriedAssessment(
  stageData: Readonly<Record<string, unknown>>,
  input: CanonicalAssessmentInput,
  reviewFeedback: boolean,
): CanonicalBatch | null {
  const value = stageData.carriedAssessment;
  if (reviewFeedback || value === null || typeof value !== "object") return null;
  const carried = value as CanonicalBatch;
  const judged: CanonicalAssessmentInput = {
    sources: carried.sources,
    sourceFacts: carried.sourceFacts,
    context: carried.context,
    contextSkips: carried.contextSkips,
    documentLayout: carried.documentLayout,
  };
  return canonicalJson(judged) === canonicalJson(input) ? carried : null;
}

/**
 * ADR-0852 §6: settles the assessment stage with the carried assessment when it judged exactly
 * this input, so no call is made again. The batch takes the successor's own ID and keeps its
 * generator, so the review that follows stays independent of it.
 */
export async function settleWithCarriedAssessment(input: {
  context: ConvergenceRuntimeContext;
  state: KnowledgeConvergenceInput;
  judged: CanonicalAssessmentInput;
  offset: number;
  batchId: string;
  reviewFeedback: boolean;
}): Promise<KnowledgeConvergenceStageResult | null> {
  const carried = reusableCarriedAssessment(
    input.state.stageData,
    input.judged,
    input.reviewFeedback,
  );
  if (carried === null) return null;
  const { offset, batchId, judged } = input;
  return completeConvergenceStage({
    sources: convergenceSourceObservation(input.context),
    artifacts: input.context.storage.artifacts,
    state: input.state,
    stage: "assessment",
    nextStage: "canonical_review",
    stageData: {
      carriedAssessment: null,
      canonicalBatch: { ...carried, offset, count: judged.sources.length, batchId },
    },
    proof: {
      status: "carried",
      carriedBatchId: carried.batchId,
      assessment: carried.assessment,
      contextSkips: judged.contextSkips ?? [],
      sourceBindings: judged.sources.map(({ path, contentHash }) => ({ path, contentHash })),
      generatorAgentId: carried.generatorAgentId,
    },
  });
}
