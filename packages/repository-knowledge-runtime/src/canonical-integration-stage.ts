import { convergenceAssessmentSources } from "./assessment-scope.js";
import {
  canonicalJson,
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

/** The byte changes the stage approves; under the store's authority drafts are only proposed. */
function approvedDraftEffects(
  context: ConvergenceRuntimeContext,
  drafts: CanonicalBatch["assessment"]["drafts"],
) {
  if (context.knowledgeStore !== undefined) return [];
  return drafts.map((draft) => ({
    path: draft.path,
    beforeHash: draft.beforeHash,
    afterHash: sha256(draft.content),
  }));
}

/**
 * ADR-0687: under the store's authority the reviewed drafts become document proposals, which the
 * next pull request that touches each document applies; no workspace, ref, or commit is made. They
 * stay inside the delegation's canonical roots, as written drafts do. Returns the stage's proof.
 */
async function proposeCanonicalDrafts(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  assertLease: () => void,
  batch: CanonicalBatch,
  approval: unknown,
) {
  const { drafts } = batch.assessment;
  const delegation = await assertConvergenceDelegation({
    repositoryRoot: context.storage.paths.repositoryRoot,
    projectId: state.baseline.projectId,
    expectedHash: state.baseline.delegationHash,
    provider: context.provider,
  });
  if (drafts.some((draft) => !pathWithinConvergenceRoots(draft.path, delegation.canonicalRoots)))
    throw new KnowledgeConvergenceRuntimeError("knowledge_authority_unavailable");
  assertLease();
  context.assertSourceExact(state);
  const stored = await context.knowledgeStore!.storeCanonicalization(drafts, new Date());
  return { status: "stored_as_proposals", stored, approval };
}

export async function integrateCanonicalBaseline(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  assertLease: () => void,
): Promise<KnowledgeConvergenceStageResult> {
  const root = context.storage.paths.repositoryRoot;
  const batch = state.stageData.canonicalBatch as CanonicalBatch | null;
  const expectedSources = convergenceAssessmentSources(state);
  const end = batch === null ? expectedSources.length : batch.offset + batch.count;
  const finish = (proof: unknown, additional: Record<string, unknown> = {}) =>
    completeConvergenceStage({
      sources: convergenceSourceObservation(context),
      artifacts: context.storage.artifacts,
      state,
      stage: "canonical_integration",
      nextStage: end < expectedSources.length ? "assessment" : "normalization_generation",
      stageData: {
        canonicalOffset: end,
        canonicalBatch: null,
        canonicalTargetParked: null,
        canonicalCoverage: [
          ...((state.stageData.canonicalCoverage as unknown[] | undefined) ?? []),
          ...(batch?.assessment.decisions ?? []).map((decision) => ({
            path: decision.path,
            contentHash: decision.contentHash,
            disposition: decision.disposition,
            assessmentHash: sha256(canonicalJson(batch!.assessment)),
          })),
        ],
        ...additional,
      },
      approvedEffects: approvedDraftEffects(context, batch?.assessment.drafts ?? []),
      proof,
    });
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
  const paths = batch.assessment.drafts.map((draft) => draft.path);
  if (batch.assessment.drafts.some((draft) => draft.beforeHash === sha256(draft.content)))
    throw new KnowledgeConvergenceRuntimeError("knowledge_semantic_review_invalid");
  // Under the store's authority no integration ref is made, so none is retained.
  const retained =
    context.knowledgeStore === undefined
      ? await inspectRetainedCanonicalIntegration(context, state, batch.assessment.drafts)
      : null;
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
  if (context.knowledgeStore !== undefined)
    return finish(await proposeCanonicalDrafts(context, state, assertLease, batch, approval));
  const diverged = retained
    ? []
    : await preflightCanonicalTargets(context, state, batch.assessment.drafts);
  if (diverged.length > 0) return parkDivergedCanonicalBatch(context, state, batch, diverged);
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
        paths.some(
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
      const integration = await integrateCanonicalWorkspace(
        context,
        state,
        authority,
        receipt.workspaceId,
        batch.assessment.drafts,
      );
      return finish({ integration, approval });
    },
  });
}
