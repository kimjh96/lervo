import { scanCompleteConfiguredRepositoryKnowledge } from "@lervo/repository-knowledge";
import { resolveConvergenceCandidates } from "./candidate-resolution.js";
import { lifecycleWriteScope } from "./convergence-write-scope.js";
import { lifecyclePlannedWrites, missingConvergencePaths } from "./lifecycle-plan-scope.js";
import { convergenceOperationEffects } from "./effect-source-fence.js";
import {
  classifyConvergenceAssets,
  recordConvergenceAssetSettlement,
  toolGeneratedOpaqueSources,
} from "./asset-verification.js";
import {
  carriedParkedSources,
  mergeParkedSources,
  obligationParkedSources,
  parkedSourcesAttention,
  type ParkedConvergenceSource,
} from "./convergence-parking.js";
import {
  lifecyclePlanRejection,
  parkedLifecycleCurrencyReasons,
  parkLifecyclePlan,
} from "./lifecycle-plan-parking.js";
import { commitSettledOutputsAtBoundary } from "./settled-output-boundary.js";
import { canonicalCoverageComplete, type CanonicalCoverage } from "./canonical-coverage.js";
import { reopenRefusedDocuments } from "./normalization-readmission.js";
import {
  pacedDocuments,
  resumePacedNormalization,
  waitForNormalizationBacklog,
} from "./normalization-pacing.js";
import { nextLifecyclePlan } from "./lifecycle-next-plan.js";
import {
  canonicalCursor,
  convergenceAssessmentSources,
  obligationCapturedSources,
} from "./assessment-scope.js";
import {
  canonicalJson,
  sha256,
  applyKnowledgeMigrationPlan,
  applyKnowledgeInstructionBridgePlan,
  inspectConfiguredDocumentNormalization,
  inspectRepositoryKnowledgeCurrency,
  type KnowledgeLintResult,
  knowledgeStageRejected,
  lintRepositoryKnowledge,
  requireCompleteRepositoryKnowledgeCoverage,
  type KnowledgeConvergenceInput,
  type KnowledgeConvergenceStageResult,
} from "@lervo/repository-knowledge";
import { withConvergenceAssignment } from "./workforce.js";
import { reviewLifecyclePlan } from "./lifecycle-plan-review.js";
import { completeConvergenceStage, waitingConvergenceStage } from "./stage-receipt.js";
import { recordConvergenceMaterialization } from "./materialization-event.js";
import { verifyConvergenceEffect } from "./stage-verification.js";
import {
  applyLifecycleEffect,
  parkedForUserOwnedContent,
  waitForLifecycleEffect,
} from "./lifecycle-effect-hold.js";
import { knowledgeEffectPreflight } from "./knowledge-effect-guard.js";
import {
  knowledgeMigrationNotice,
  lifecycleCrossCheck,
  lifecycleEffectNotice,
} from "./lifecycle-effect-notice.js";
import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { resolveConvergenceAssetDispositions } from "./asset-disposition-manifest.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import { convergenceSourceObservation } from "./source-observation.js";

export async function verifyConvergenceLifecycle(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  assertLease: () => void,
): Promise<KnowledgeConvergenceStageResult> {
  const root = context.storage.paths.repositoryRoot;
  await scanCompleteConfiguredRepositoryKnowledge(root);
  // A pre-ADR-0479 obligation retained a canonical rejection here; canonical isolation resumes it.
  if (state.stageData.canonicalRejection != null)
    return completeConvergenceStage({
      sources: convergenceSourceObservation(context),
      artifacts: context.storage.artifacts,
      state,
      stage: "lifecycle_verification",
      nextStage: "assessment",
      stageData: { canonicalRejection: null },
      proof: { status: "retained_rejection_isolated" },
    });
  const reopened = await reopenRefusedDocuments(context, state);
  if (reopened !== null) return reopened;
  const resumed = await resumePacedNormalization(context, state);
  if (resumed !== null) return resumed;
  const candidates = await resolveConvergenceCandidates(context, state, assertLease);
  if (candidates !== null) return candidates;
  // Publication and instruction bridges bind HEAD, so they are planned only after this commit.
  const committed = await commitSettledOutputsAtBoundary(context, state, "lifecycle_verification");
  if (committed !== null) return committed;
  const plan = await nextLifecyclePlan(context, state);
  if (plan) {
    const bridgePlan = "profile" in plan;
    const paths = plan.operations
      .filter((operation) => operation.action !== "unchanged")
      .map((operation) => operation.path);
    let approval: Awaited<ReturnType<typeof reviewLifecyclePlan>> | null = null;
    try {
      approval =
        bridgePlan && plan.status === "review_required"
          ? await reviewLifecyclePlan(context, state, assertLease, plan, paths)
          : null;
    } catch (error) {
      const rejection = lifecyclePlanRejection(error);
      if (rejection === null || !bridgePlan) throw error;
      return completeConvergenceStage({
        sources: convergenceSourceObservation(context),
        artifacts: context.storage.artifacts,
        state,
        stage: "lifecycle_verification",
        nextStage: "lifecycle_verification",
        stageData: {
          parkedSources: parkLifecyclePlan(
            obligationParkedSources(state),
            "instruction_bridge",
            rejection,
          ),
        },
        proof: {
          status: "lifecycle_plan_parked",
          planKind: "instruction_bridge",
          planHash: rejection.planHash,
        },
      });
    }
    // ADR-0561: a reviewed bridge plan carries its own exact path set, but user-owned bytes stay
    // inside the delegated roots (AGENTS.md invariant 5); outside them the plan is parked.
    const reviewed = approval !== null;
    const parkedUserOwned =
      reviewed && bridgePlan
        ? await parkedForUserOwnedContent({
            context,
            state,
            kind: "instruction_bridge",
            plan,
          })
        : null;
    if (parkedUserOwned !== null) return parkedUserOwned;
    const writeScope = await lifecycleWriteScope({ repositoryRoot: root, plan, paths, reviewed });
    return withConvergenceAssignment({
      storage: context.storage,
      provider: context.provider,
      stage: "lifecycle_verification",
      role: "writer",
      state,
      paths,
      writeScope,
      assertLease,
      run: async (authority) => {
        if (
          (writeScope === "delegation_roots" &&
            missingConvergencePaths(paths, [
              ...authority.delegation.canonicalRoots,
              ...authority.delegation.normalizationRoots,
            ]).length > 0) ||
          approval?.reviewerAgentId === authority.agent.agentId
        )
          throw new KnowledgeConvergenceRuntimeError("knowledge_authority_unavailable");
        // ADR-0561 and ADR-0708: in a convergence view an effect applies without a commit, unless
        // the owner holds the repository; anywhere else the base-branch rule of ADR-0610 holds it.
        const hold = await knowledgeEffectPreflight(root, paths, { generated: approval === null });
        if (hold !== null)
          return waitForLifecycleEffect({ context, state, planId: plan.planId, hold });
        await authority.assertCurrent();
        context.assertSourceExact(state);
        const record = async (receipt: unknown) => {
          await authority.assertCurrent();
          const validation = await cleanLifecycleLint(
            root,
            bridgePlan ? { allowTransactionPlanId: plan.planId } : {},
          );
          const verification = await verifyConvergenceEffect(
            context,
            authority,
            state.baseline.policyHash,
          );
          await recordConvergenceMaterialization(context.storage, {
            operation: bridgePlan ? "instruction_bridge_update" : "migrate",
            planId: plan.planId,
            sourceSnapshotId: plan.sourceSnapshotId,
            policyHash: state.baseline.policyHash,
            receipt: { receipt, approval, verification },
            created: [],
            updated: paths,
            deleted: [],
            validation,
          });
        };
        const { receipt, commit } = await applyLifecycleEffect({
          repositoryRoot: root,
          writes: lifecyclePlannedWrites(plan),
          notice: bridgePlan
            ? lifecycleEffectNotice(plan, lifecycleCrossCheck(approval))
            : knowledgeMigrationNotice(plan.planId),
          generated: approval === null,
          apply: (onWritesKept) => applyLifecyclePlan(plan, record, onWritesKept),
          assertCurrent: () => authority.assertCurrent(),
        });
        context.sourceObservation?.noteChange();
        return completeConvergenceStage({
          sources: convergenceSourceObservation(context),
          artifacts: context.storage.artifacts,
          state,
          stage: "lifecycle_verification",
          nextStage: "lifecycle_verification",
          stageData: {},
          approvedEffects: convergenceOperationEffects(plan.operations),
          ...(commit === null
            ? {}
            : { committedHead: { before: commit.before, after: commit.after } }),
          proof: {
            status: "ordered_lifecycle_applied",
            receipt,
            approval,
            commit: commit === null ? null : commit.after,
          },
        });
      },
    });
  }
  // The pair proves currency and lint read one stable snapshot; the asset settlement below fences.
  const sources = convergenceSourceObservation(context);
  const before = await sources.current(state.baseline.policyHash);
  const currency = await inspectRepositoryKnowledgeCurrency(root);
  const lint = await lintRepositoryKnowledge(root);
  const after = await sources.current(state.baseline.policyHash);
  const expectedSources = convergenceAssessmentSources(state);
  const offset = canonicalCursor(state);
  if (before.snapshotHash !== after.snapshotHash)
    throw new KnowledgeConvergenceRuntimeError("source_bytes_changed");
  const pendingNormalization = (
    await inspectConfiguredDocumentNormalization({ repositoryRoot: root })
  ).pendingDocuments;
  const parked = await currentParkedSources(
    context,
    state,
    expectedSources,
    pendingNormalization,
    currency.reasons,
  );
  const coverage = (state.stageData.canonicalCoverage as CanonicalCoverage[] | undefined) ?? [];
  // Parked documents are reported as parked, and paced ones are waited for (ADR-1161).
  const { paced, nothingElseLeft } = pacedDocuments({
    state,
    parked,
    pendingNormalization,
    currencyReasons: currency.reasons,
  });
  if (
    (!currency.current && !nothingElseLeft) ||
    lint.coverage !== "complete" ||
    !lint.valid ||
    offset !== expectedSources.length ||
    !canonicalCoverageComplete(coverage, expectedSources, parked)
  )
    return waitingConvergenceStage({
      artifacts: context.storage.artifacts,
      state,
      kind: "attention_required",
      reason: "knowledge_lifecycle_incomplete",
      dependency: {
        kind: "lifecycle_currency",
        snapshotHash: state.snapshotHash,
        currency,
        lintHash: sha256(canonicalJson(lint)),
        coveredSources: offset,
        expectedSources: expectedSources.length,
      },
    });
  // Before the parked ones: their attention holds until bytes change, and would hold these with it.
  if (paced.length) return waitForNormalizationBacklog(context, state, paced.length);
  if (parked.length) return parkedSourcesAttention(context.storage.artifacts, state, parked);
  return withConvergenceAssignment({
    storage: context.storage,
    provider: context.provider,
    stage: "lifecycle_verification",
    role: "reviewer",
    state,
    paths: [...new Set(state.baseline.sources.map((source) => source.path.split("/")[0]!))],
    assertLease,
    run: async (authority) => {
      const assets = classifyConvergenceAssets(
        root,
        state,
        authority.delegation,
        await toolGeneratedOpaqueSources(root, state),
      );
      const verification = await verifyConvergenceEffect(
        context,
        authority,
        state.baseline.policyHash,
      );
      context.assertSourceExact(state);
      const assetSettlement = await recordConvergenceAssetSettlement(
        context.storage.artifacts,
        assets,
        verification,
      );
      return completeConvergenceStage({
        sources: convergenceSourceObservation(context),
        artifacts: context.storage.artifacts,
        state,
        stage: "lifecycle_verification",
        nextStage: null,
        stageData: {},
        knowledgeSnapshotHash: currency.snapshotHash,
        proof: {
          currency,
          lint,
          verification,
          scopeHash: sha256(canonicalJson(state.baseline.sources)),
          coveredSources: offset,
          canonicalCoverageHash: sha256(canonicalJson(coverage)),
          assetDispositionHash: sha256(
            canonicalJson(resolveConvergenceAssetDispositions(root, authority.delegation)),
          ),
          assetSettlement,
        },
      });
    },
  });
}

/**
 * Parked sources of this obligation and the latest earlier one, still bound to their exact bytes:
 * a canonical one to the bytes its assessment binds, a normalization one to the present bytes this
 * obligation's own writes left.
 * A parked normalization document counts only while it is still pending.
 */
async function currentParkedSources(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  expectedSources: readonly { path: string; contentHash: string }[],
  pendingNormalization: readonly string[],
  currencyReasons: readonly string[],
): Promise<ParkedConvergenceSource[]> {
  const assessed = new Map(expectedSources.map((source) => [source.path, source.contentHash]));
  const captured = new Map(
    obligationCapturedSources(state).map((source) => [source.path, source.contentHash]),
  );
  const pending = new Set(pendingNormalization);
  return mergeParkedSources(
    await carriedParkedSources(context.storage, state),
    obligationParkedSources(state),
  ).filter((item) =>
    // A parked plan stays parked only while its lifecycle work is still pending.
    item.stage === "lifecycle"
      ? [...parkedLifecycleCurrencyReasons([item])].some((reason) =>
          currencyReasons.includes(reason),
        )
      : item.stage === "canonical"
        ? assessed.get(item.path) === item.contentHash
        : pending.has(item.path) && captured.get(item.path) === item.contentHash,
  );
}

/** Applies a lifecycle plan as its own kind; both kinds say when a failure left writes behind. */
async function applyLifecyclePlan(
  plan: NonNullable<Awaited<ReturnType<typeof nextLifecyclePlan>>>,
  recordApplied: (receipt: unknown) => Promise<void>,
  onWritesKept: () => void,
) {
  if (!("profile" in plan))
    return applyKnowledgeMigrationPlan(plan, new Date(), recordApplied, { onWritesKept });
  return applyKnowledgeInstructionBridgePlan({
    plan,
    now: new Date(),
    recordApplied,
    onWritesKept,
    ...(plan.status === "review_required"
      ? { approvedOperationId: plan.operationId, approvedHash: plan.approvalHash }
      : {}),
  });
}

/** The lint of the applied plan; its error findings are named in the failure that undoes the plan. */
async function cleanLifecycleLint(
  root: string,
  options: Parameters<typeof lintRepositoryKnowledge>[1],
): Promise<KnowledgeLintResult> {
  const validation = await lintRepositoryKnowledge(root, options);
  requireCompleteRepositoryKnowledgeCoverage(validation);
  if (!validation.valid)
    throw knowledgeStageRejected(
      "the lifecycle plan",
      validation.issues.filter((issue) => issue.severity === "error"),
    );
  return validation;
}
