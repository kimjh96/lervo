import {
  assertConvergenceEffectSources,
  type ConvergenceApprovedEffect,
} from "./effect-source-fence.js";
import {
  canonicalJson,
  type KnowledgeConvergenceInput,
  type KnowledgeConvergenceReceipt,
  type KnowledgeConvergenceStageResult,
} from "@lervo/repository-knowledge";
import type { KnowledgeConvergenceStage } from "@lervo/schemas";
import type { ArtifactStore } from "@lervo/storage-contract";

import type { ConvergenceSourceCapture } from "./source-capture.js";
import type { ConvergenceSourceObservation } from "./source-observation.js";
import { convergenceEvaluationContract } from "./evaluation-contract.js";

/**
 * ADR-0667: a capture equal to the baseline's own capture is left out. Every reader of
 * `sourceCapture` already falls back to the baseline's sources and commit, so the meaning is the
 * same for this release and for every earlier one, and the input no longer carries a second copy
 * of the source list.
 */
function withSourceCapture(
  stageData: Record<string, unknown>,
  capture: ConvergenceSourceCapture,
  baseline: KnowledgeConvergenceInput["baseline"],
): Record<string, unknown> {
  const { sourceCapture: _earlier, ...rest } = stageData;
  return capture.snapshotHash === baseline.sourceSnapshotHash &&
    capture.snapshotId === baseline.sourceSnapshotId &&
    capture.head === baseline.sourceCommit &&
    canonicalJson(capture.sources) === canonicalJson(baseline.sources)
    ? rest
    : { ...rest, sourceCapture: capture };
}

export async function completeConvergenceStage(input: {
  /** The receipt records a binding; settlement fences it exactly before the durable claim. */
  sources: ConvergenceSourceObservation;
  artifacts: ArtifactStore;
  state: KnowledgeConvergenceInput;
  stage: KnowledgeConvergenceStage;
  nextStage: KnowledgeConvergenceStage | null;
  /**
   * Later stages that have nothing to do either, for the reason `proof` gives. Each gets its own
   * receipt from this one look at the repository, because an obligation ends with one of every stage.
   */
  emptyStages?: readonly KnowledgeConvergenceStage[];
  stageData: Record<string, unknown>;
  proof: unknown;
  approvedEffects?: ConvergenceApprovedEffect[];
  knowledgeSnapshotHash?: string;
  /** This stage's own commit of settled outputs, verified as a child of the observed HEAD. */
  committedHead?: { before: string; after: string };
}): Promise<KnowledgeConvergenceStageResult> {
  const capture = await input.sources.current(input.state.baseline.policyHash);
  assertConvergenceEffectSources(input.state, capture, input.approvedEffects, input.committedHead);
  const stages = [input.stage, ...(input.emptyStages ?? [])];
  const receipts: KnowledgeConvergenceReceipt[] = [];
  for (const stage of stages) {
    const proof = await input.artifacts.put(
      canonicalJson({
        schemaVersion: 1,
        obligationId: input.state.obligationId,
        stage,
        sourceSnapshotHash: input.state.snapshotHash,
        resultSnapshotHash: capture.snapshotHash,
        policyHash: input.state.baseline.policyHash,
        delegationHash: input.state.baseline.delegationHash,
        proof: input.proof,
        previousReceipt:
          input.state.receipts.findLast((receipt) => receipt.stage === stage)?.artifactHash ?? null,
        approvedEffects: input.approvedEffects ?? [],
        committedHead: input.committedHead ?? null,
      }),
    );
    receipts.push({
      stage,
      artifactHash: proof.contentHash,
      snapshotHash: capture.snapshotHash,
    });
  }
  const state: KnowledgeConvergenceInput = {
    ...input.state,
    snapshotHash: capture.snapshotHash,
    receipts: [
      ...input.state.receipts.filter((receipt) => !stages.includes(receipt.stage)),
      ...receipts,
    ],
    stageData: withSourceCapture(
      { ...input.state.stageData, ...input.stageData },
      capture,
      input.state.baseline,
    ),
  };
  return {
    state: "current",
    input: state,
    assignmentId: null,
    leaseGeneration: null,
    failureCode: null,
    dependencyHash: null,
    nextStage: input.nextStage,
    ...(input.knowledgeSnapshotHash === undefined
      ? {}
      : { knowledgeSnapshotHash: input.knowledgeSnapshotHash }),
  };
}

export async function waitingConvergenceStage(input: {
  artifacts: ArtifactStore;
  state: KnowledgeConvergenceInput;
  reason: string;
  dependency: unknown;
  kind?: "waiting_authority" | "attention_required" | "recovery_required";
}): Promise<KnowledgeConvergenceStageResult> {
  // ADR-0485: the settled stall names the logic that evaluated it.
  const dependency = await input.artifacts.put(
    canonicalJson(
      input.dependency !== null && typeof input.dependency === "object"
        ? { ...input.dependency, evaluationContract: convergenceEvaluationContract() }
        : input.dependency,
    ),
  );
  return {
    state: input.kind ?? "waiting_authority",
    input: input.state,
    assignmentId: null,
    leaseGeneration: null,
    failureCode: input.reason,
    dependencyHash: dependency.contentHash,
    nextStage: null,
  };
}
