import { convergenceAssessmentSources, rebindAssessmentSources } from "./assessment-scope.js";
import {
  canonicalJson,
  instructionBridgeRecordPaths,
  sha256,
  type KnowledgeConvergenceInput,
  type KnowledgeConvergenceStageResult,
} from "@lervo/repository-knowledge";
import { withConvergenceAssignment } from "./workforce.js";
import { completeConvergenceStage } from "./stage-receipt.js";
import type { CanonicalBatch } from "./canonical-review.js";
import { sealCanonicalDrafts } from "./canonical-workspace.js";
import { integrateCanonicalWorkspace } from "./canonical-integration-effect.js";
import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { assertConvergenceDelegation, pathWithinConvergenceRoots } from "./delegation.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import { preflightCanonicalTargets } from "./canonical-target-preflight.js";
import { inspectRetainedCanonicalIntegration } from "./canonical-integration-recovery.js";
import {
  parkDivergedCanonicalBatch,
  parkCanonicalTargetBatch,
} from "./canonical-target-parking.js";
import { canonicalDocumentLayout, capacityBlocked } from "./canonical-layout.js";
import { retireCapacityBlockedRefDrafts } from "./canonical-capacity-recovery.js";
import { convergenceSourceObservation } from "./source-observation.js";
import { approvedCanonicalAdvance } from "./canonical-isolation.js";
import type { ConvergenceApprovedEffect } from "./effect-source-fence.js";

/**
 * The stage result of an integrated batch: the cursor and held sources from
 * `approvedCanonicalAdvance`, coverage for the sources it decided (ADR-0858), and the bytes its
 * effects left for the assessments still to come.
 */
function canonicalIntegrationResult(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  batch: CanonicalBatch | null,
  sourceCount: number,
) {
  const approved = batch === null ? null : approvedCanonicalAdvance(state, batch);
  const advance = approved ?? {
    held: new Set<string>(),
    stageData: { canonicalOffset: sourceCount },
  };
  // A held source settles nothing here; its own workset records its decision (ADR-0858).
  const canonicalCoverage = [
    ...((state.stageData.canonicalCoverage as { path: string }[] | undefined) ?? []),
    ...(batch?.assessment.decisions ?? [])
      .filter((decision) => !advance.held.has(decision.path))
      .map((decision) => ({
        path: decision.path,
        contentHash: decision.contentHash,
        disposition: decision.disposition,
        assessmentHash: sha256(canonicalJson(batch!.assessment)),
      })),
  ];
  return (proof: unknown, effects: readonly ConvergenceApprovedEffect[] = []) =>
    completeConvergenceStage({
      sources: convergenceSourceObservation(context),
      artifacts: context.storage.artifacts,
      state,
      stage: "canonical_integration",
      // ADR-0958: normalization has a turn after every settled workset.
      nextStage: "normalization_generation",
      stageData: {
        ...advance.stageData,
        canonicalBatch: null,
        canonicalTargetParked: null,
        canonicalCoverage,
        ...(approved === null || effects.length === 0
          ? {}
          : rebindAssessmentSources(state, {
              offset: approved.stageData.canonicalOffset,
              settled: new Set(canonicalCoverage.map((item) => item.path)),
              held: approved.stageData.canonicalHeldSources,
              written: effects.flatMap(({ path, afterHash }) =>
                afterHash === null ? [] : [{ path, contentHash: afterHash }],
              ),
            })),
      },
      approvedEffects: [...effects],
      proof,
    });
}

export async function integrateCanonicalBaseline(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  assertLease: () => void,
): Promise<KnowledgeConvergenceStageResult> {
  const root = context.storage.paths.repositoryRoot;
  const batch = state.stageData.canonicalBatch as CanonicalBatch | null;
  const expectedSources = convergenceAssessmentSources(state);
  const finish = canonicalIntegrationResult(context, state, batch, expectedSources.length);
  if (batch === null) return finish({ status: "empty_scope" });
  const approval = state.stageData.canonicalApproval as {
    assessmentHash?: string;
    reviewerAgentId?: string;
    delegationHash?: string;
    policyHash?: string;
  } | null;
  if (
    !approval ||
    approval.assessmentHash !== sha256(canonicalJson(batch.assessment)) ||
    approval.delegationHash !== state.baseline.delegationHash ||
    approval.policyHash !== state.baseline.policyHash
  )
    throw new KnowledgeConvergenceRuntimeError("knowledge_semantic_review_invalid");
  if (!batch.assessment.drafts.length)
    return finish({
      status: "semantically_covered",
      approval,
      sourceBindings: batch.sources.map(({ path, contentHash }) => ({ path, contentHash })),
    });
  const draftPaths = batch.assessment.drafts.map((draft) => draft.path);
  if (batch.assessment.drafts.some((draft) => draft.beforeHash === sha256(draft.content)))
    throw new KnowledgeConvergenceRuntimeError("knowledge_semantic_review_invalid");
  const retained = await inspectRetainedCanonicalIntegration(
    context,
    state,
    batch.assessment.drafts,
  );
  const layout = await canonicalDocumentLayout(root, batch.assessment.drafts);
  if (capacityBlocked(layout)) {
    const retiredRefEffect =
      retained === null
        ? undefined
        : await retireCapacityBlockedRefDrafts({
            repositoryRoot: root,
            ref: retained.plan.targetRef,
            target: retained.completion.targetAfterCommit,
            drafts: batch.assessment.drafts,
            assertCurrent: async () => {
              assertLease();
              await assertConvergenceDelegation({
                repositoryRoot: root,
                projectId: state.baseline.projectId,
                expectedHash: state.baseline.delegationHash,
                provider: context.provider,
              });
              context.assertSourceExact(state);
            },
            fenceRefWrite: () => context.assertSourceExact(state),
          });
    if (retiredRefEffect !== undefined) context.sourceObservation?.noteChange();
    return parkCanonicalTargetBatch(context, state, batch, {
      reason: "layout_capacity_exceeded",
      layoutCapacityHash: layout.capacityHash,
      codes: [...new Set(layout.worseningBlockers.map((blocker) => blocker.code))],
      ...(retiredRefEffect === undefined ? {} : { retiredRefEffect }),
    });
  }
  const diverged = retained
    ? []
    : await preflightCanonicalTargets(context, state, batch.assessment.drafts);
  if (diverged.length > 0) return parkDivergedCanonicalBatch(context, state, batch, diverged);
  // A sealed commit may change only its assignment's paths; the record moves with its entrypoint.
  const paths = [...draftPaths, ...(await instructionBridgeRecordPaths(root, draftPaths))];
  const sealed = await withConvergenceAssignment({
    storage: context.storage,
    provider: context.provider,
    stage: "canonical_integration",
    role: "writer",
    state,
    paths,
    assertLease,
    run: async (authority) => {
      if (
        draftPaths.some(
          (path) => !pathWithinConvergenceRoots(path, authority.delegation.canonicalRoots),
        ) ||
        authority.agent.agentId === approval.reviewerAgentId
      )
        throw new KnowledgeConvergenceRuntimeError("knowledge_authority_unavailable");
      const receipt = await sealCanonicalDrafts(context, state, authority, batch.assessment.drafts);
      return {
        state: "current",
        input: { ...state, stageData: { ...state.stageData, canonicalSealed: receipt } },
        assignmentId: null,
        leaseGeneration: null,
        failureCode: null,
        dependencyHash: null,
        nextStage: "canonical_integration",
      };
    },
  });
  const receipt = sealed.input.stageData.canonicalSealed as { workspaceId: string };
  return withConvergenceAssignment({
    storage: context.storage,
    provider: context.provider,
    stage: "canonical_integration",
    role: "integrator",
    state: sealed.input,
    paths,
    assertLease,
    run: async (authority) => {
      if (authority.agent.agentId === approval.reviewerAgentId)
        throw new KnowledgeConvergenceRuntimeError("knowledge_authority_unavailable");
      const { receipt: integration, effects } = await integrateCanonicalWorkspace(
        context,
        state,
        authority,
        receipt.workspaceId,
        batch.assessment.drafts,
      );
      return finish({ integration, approval }, effects);
    },
  });
}
