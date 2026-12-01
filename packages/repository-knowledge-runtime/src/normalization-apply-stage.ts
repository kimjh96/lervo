import { convergenceOperationEffects } from "./effect-source-fence.js";
import {
  loadDocumentNormalizationCandidate,
  createDocumentNormalizationPlan,
  applyDocumentNormalizationPlan,
  inspectConfiguredDocumentNormalization,
  lintRepositoryKnowledge,
  type DocumentNormalizationCandidate,
  normalizationKnowledgeLintCodes,
  KnowledgeStageBrokenLinkError,
  validateKnowledgeStage,
  type DocumentNormalizationPlan,
  type KnowledgeConvergenceInput,
  type KnowledgeConvergenceStageResult,
} from "@lervo/repository-knowledge";
import type { ConvergenceKnowledgeStore } from "./convergence-store-results.js";
import {
  convergenceNormalizationRecords,
  inspectConvergenceNormalization,
} from "./convergence-normalization-records.js";
import { withConvergenceAssignment } from "./workforce.js";
import { pathWithinConvergenceRoots } from "./delegation.js";
import { completeConvergenceStage } from "./stage-receipt.js";
import { verifyConvergenceEffect } from "./stage-verification.js";
import { recordConvergenceMaterialization } from "./materialization-event.js";
import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import type { NormalizationBatch } from "./normalization-generation.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import { convergenceSourceObservation } from "./source-observation.js";
import {
  normalizationRejections,
  recordNormalizationLinkRejections,
} from "./normalization-rejection.js";
import {
  normalizationPlanStale,
  settledStaleNormalization,
  staleNormalizationCandidate,
} from "./normalization-stale.js";

/**
 * ADR-0687: under the store's authority the reviewed plan becomes document proposals and records
 * in the store, which the next pull request that touches each document applies; no repository
 * byte is written, so the stage approves no byte change.
 */
async function storeNormalizationBatch(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  store: ConvergenceKnowledgeStore,
  input: { plan: DocumentNormalizationPlan; batch: NormalizationBatch; review: unknown },
): Promise<KnowledgeConvergenceStageResult> {
  if (input.plan.status !== "review_required")
    throw new KnowledgeConvergenceRuntimeError("knowledge_reconciliation_conflict");
  context.assertSourceExact(state);
  const stored = await store.storeNormalization(input.plan, new Date());
  const pending = await inspectConvergenceNormalization(context);
  return completeConvergenceStage({
    sources: convergenceSourceObservation(context),
    artifacts: context.storage.artifacts,
    state,
    stage: "normalization_apply",
    nextStage: pending.pendingDocuments.length
      ? "normalization_generation"
      : "lifecycle_verification",
    stageData: {
      normalizationCursor: input.batch.paths.at(-1) ?? "",
      normalizationBatch: null,
      normalizationAcceptedCandidateId: null,
      normalizationReview: null,
      canonicalBatch: null,
      ...settledStaleNormalization,
    },
    proof: {
      status: "stored_as_proposals",
      planId: input.plan.planId,
      stored,
      review: input.review,
    },
  });
}

/** The plan of a reviewed candidate, against the records this stage reads. */
async function planNormalization(
  context: ConvergenceRuntimeContext,
  candidate: DocumentNormalizationCandidate,
): Promise<DocumentNormalizationPlan> {
  return createDocumentNormalizationPlan({
    repositoryRoot: context.storage.paths.repositoryRoot,
    candidate,
    now: new Date(),
    ...(await convergenceNormalizationRecords(context)),
  });
}

export async function applyNormalizationBatch(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  assertLease: () => void,
): Promise<KnowledgeConvergenceStageResult> {
  const root = context.storage.paths.repositoryRoot;
  const batch = state.stageData.normalizationBatch as NormalizationBatch | null;
  const id = state.stageData.normalizationAcceptedCandidateId;
  if (batch === null || id === null)
    return completeConvergenceStage({
      sources: convergenceSourceObservation(context),
      artifacts: context.storage.artifacts,
      state,
      stage: "normalization_apply",
      nextStage: batch === null ? "lifecycle_verification" : "normalization_generation",
      // A wholly rejected batch settles its review here; a regeneration binds its own context.
      stageData: {
        normalizationCursor: batch?.paths.at(-1) ?? "",
        ...(batch === null ? {} : { normalizationReview: null }),
        ...settledStaleNormalization,
      },
      proof: { status: "no_approved_effect" },
    });
  if (typeof id !== "string" || !batch)
    throw new KnowledgeConvergenceRuntimeError("knowledge_job_source_invalid");
  const candidate = await loadDocumentNormalizationCandidate({
    repositoryRoot: root,
    candidateId: id,
  });
  let reviewedPlan;
  try {
    reviewedPlan = await planNormalization(context, candidate);
  } catch (error) {
    if (!normalizationPlanStale(error)) throw error;
    return staleNormalizationCandidate(context, state, candidate.candidateId);
  }
  const writePaths = [
    ...new Set(
      reviewedPlan.operations
        .filter((operation) => operation.action !== "unchanged")
        .map((operation) => operation.path),
    ),
  ];
  const paths = [
    ...new Set(
      candidate.items.flatMap((item) => [
        item.sourcePath,
        ...item.outputs.map((output) => output.path),
      ]),
    ),
  ];
  return withConvergenceAssignment({
    storage: context.storage,
    provider: context.provider,
    stage: "normalization_apply",
    role: "writer",
    state,
    paths: writePaths,
    assertLease,
    run: async (authority) => {
      if (
        paths.some(
          (path) => !pathWithinConvergenceRoots(path, authority.delegation.normalizationRoots),
        )
      )
        throw new KnowledgeConvergenceRuntimeError("knowledge_authority_unavailable");
      const review = state.stageData.normalizationReview as
        | {
            reviewerAgentId?: string;
            decisions?: { operationId: string; decision: string; sourceContentHash: string }[];
          }
        | undefined;
      if (
        !review ||
        review.reviewerAgentId === authority.agent.agentId ||
        candidate.items.some(
          (item) =>
            !review.decisions?.some(
              (decision) =>
                decision.operationId === item.operationId &&
                decision.decision === "approve" &&
                decision.sourceContentHash === item.sourceContentHash,
            ),
        )
      )
        throw new KnowledgeConvergenceRuntimeError("knowledge_semantic_review_invalid");
      await authority.assertCurrent();
      context.assertSourceExact(state);
      let plan;
      try {
        plan = await planNormalization(context, candidate);
      } catch (error) {
        // ADR-0604: the lifecycle can also move between the first plan and this exact check.
        if (!normalizationPlanStale(error)) throw error;
        return staleNormalizationCandidate(context, state, candidate.candidateId);
      }
      const store = context.knowledgeStore;
      if (store !== undefined)
        return storeNormalizationBatch(context, state, store, { plan, batch, review });
      const beforeLint = await lintRepositoryKnowledge(root);
      let verification: string[] = [];
      let receipt: Awaited<ReturnType<typeof applyDocumentNormalizationPlan>>;
      try {
        receipt = await applyDocumentNormalizationPlan({
          plan,
          candidate,
          now: new Date(),
          approvals: candidate.items.map(({ operationId, approvalHash }) => ({
            operationId,
            approvalHash,
          })),
          recordApplied: async (effect) => {
            await authority.assertCurrent();
            const validation = validateKnowledgeStage({
              stage: "background normalization",
              before: beforeLint,
              after: await lintRepositoryKnowledge(root, { allowTransactionPlanId: plan.planId }),
              ownedErrorCodes: normalizationKnowledgeLintCodes,
              rejectNewBrokenLinksIn: new Set(
                plan.operations
                  .filter(
                    (operation) =>
                      operation.action !== "delete" && operation.action !== "unchanged",
                  )
                  .map((operation) => operation.path),
              ),
              expectedTransitionCodes: new Set(
                paths.includes("AGENTS.md") || paths.includes("CLAUDE.md")
                  ? ["instruction_bridge_binding_stale"]
                  : [],
              ),
            });
            verification = await verifyConvergenceEffect(
              context,
              authority,
              state.baseline.policyHash,
            );
            await recordConvergenceMaterialization(context.storage, {
              operation: "normalize_documents",
              planId: plan.planId,
              sourceSnapshotId: plan.sourceSnapshotId,
              policyHash: state.baseline.policyHash,
              receipt: effect,
              created: effect.created,
              updated: effect.updated,
              deleted: effect.deleted,
              validation,
            });
          },
        });
      } catch (error) {
        if (!(error instanceof KnowledgeStageBrokenLinkError)) throw error;
        // The bytes are already rolled back. The rewrite is settled like a review rejection, so it
        // regenerates with the reason until its bounded attempts run out and is then parked; convergence
        // moves on either way.
        return completeConvergenceStage({
          sources: convergenceSourceObservation(context),
          artifacts: context.storage.artifacts,
          state,
          stage: "normalization_apply",
          nextStage: "normalization_generation",
          stageData: {
            normalizationCursor: batch.paths.at(-1) ?? "",
            normalizationBatch: null,
            normalizationAcceptedCandidateId: null,
            normalizationReview: null,
            normalizationRejected: null,
            ...settledStaleNormalization,
            normalizationRejections: recordNormalizationLinkRejections(
              normalizationRejections(state),
              candidate,
              error.links,
            ),
          },
          proof: { status: "broken_links_rejected", links: error.links.slice(0, 20) },
        });
      }
      context.sourceObservation?.noteChange();
      const pending = await inspectConfiguredDocumentNormalization({ repositoryRoot: root });
      return completeConvergenceStage({
        sources: convergenceSourceObservation(context),
        artifacts: context.storage.artifacts,
        state,
        stage: "normalization_apply",
        nextStage: pending.pendingDocuments.length
          ? "normalization_generation"
          : "lifecycle_verification",
        stageData: {
          normalizationCursor: batch.paths.at(-1) ?? "",
          normalizationBatch: null,
          normalizationAcceptedCandidateId: null,
          normalizationReview: null,
          canonicalBatch: null,
          ...settledStaleNormalization,
        },
        approvedEffects: convergenceOperationEffects(plan.operations),
        proof: { receipt, verification, review },
      });
    },
  });
}
