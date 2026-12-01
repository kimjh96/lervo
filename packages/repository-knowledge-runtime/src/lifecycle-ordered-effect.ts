// The ordered lifecycle effects of lifecycle verification: an instruction bridge update, then the
// structural knowledge migration, each reviewed or bounded to the delegation's roots, applied as
// its own commit (ADR-0561, ADR-0610). Under the store's authority (ADR-0687) only a plan that
// writes no file Git tracks applies; any other waits, and currency reports it pending.
import {
  canonicalJson,
  sha256,
  createKnowledgeMigrationPlan,
  applyKnowledgeMigrationPlan,
  createKnowledgeInstructionBridgePlan,
  applyKnowledgeInstructionBridgePlan,
  lintRepositoryKnowledge,
  type KnowledgeConvergenceInput,
  type KnowledgeConvergenceStageResult,
} from "@lervo/repository-knowledge";

import {
  carriedParkedSources,
  mergeParkedSources,
  obligationParkedSources,
} from "./convergence-parking.js";
import { pathWithinConvergenceRoots } from "./delegation.js";
import { convergenceOperationEffects } from "./effect-source-fence.js";
import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { knowledgeEffectPreflight } from "./knowledge-effect-guard.js";
import {
  applyLifecycleEffect,
  parkedForUserOwnedContent,
  waitForLifecycleEffect,
} from "./lifecycle-effect-hold.js";
import {
  knowledgeMigrationNotice,
  lifecycleCrossCheck,
  lifecycleEffectNotice,
} from "./lifecycle-effect-notice.js";
import {
  lifecyclePlanParked,
  lifecyclePlanRejection,
  parkLifecyclePlan,
} from "./lifecycle-plan-parking.js";
import { reviewLifecyclePlan } from "./lifecycle-plan-review.js";
import { convergenceManagedKnowledgePath } from "./managed-knowledge-scope.js";
import { recordConvergenceMaterialization } from "./materialization-event.js";
import { convergenceSourceObservation } from "./source-observation.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import { completeConvergenceStage } from "./stage-receipt.js";
import { verifyConvergenceEffect } from "./stage-verification.js";
import { storeAuthorityMayWrite } from "./store-authority-write-boundary.js";
import { withConvergenceAssignment, type ConvergenceAssignmentAuthority } from "./workforce.js";

/**
 * The next ordered plan: a pending bridge not parked at its exact bytes, else a migration with
 * changes. ADR-0687: under the store's authority Lervo writes only files Git neither tracks nor
 * would track, such as its private state and an ignored `docs/knowledge/` projection, so a fresh
 * clone rebuilds them; a plan that changes a tracked file is not applied, and currency reports it.
 */
async function nextOrderedLifecyclePlan(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
) {
  const root = context.storage.paths.repositoryRoot;
  const bridge = await createKnowledgeInstructionBridgePlan({
    repositoryRoot: root,
    provider: "claude",
  });
  const migration = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" });
  // ADR-0485: a parked exact bridge plan yields to the remaining lifecycle work.
  const parkedPlans = mergeParkedSources(
    await carriedParkedSources(context.storage, state),
    obligationParkedSources(state),
  );
  const bridgePending =
    bridge.status !== "current" &&
    !lifecyclePlanParked(parkedPlans, "instruction_bridge", sha256(canonicalJson(bridge)));
  const plan = bridgePending
    ? bridge
    : migration.operations.some((operation) => operation.action !== "unchanged")
      ? migration
      : null;
  if (plan === null || context.knowledgeStore === undefined) return plan;
  const changed = plan.operations
    .filter((operation) => operation.action !== "unchanged")
    .map((operation) => operation.path);
  return (await storeAuthorityMayWrite(root, changed)) ? plan : null;
}

/** Records an applied ordered effect once the repository lints valid and its suites verify. */
function orderedEffectRecorder(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  authority: ConvergenceAssignmentAuthority,
  effect: {
    plan: NonNullable<Awaited<ReturnType<typeof nextOrderedLifecyclePlan>>>;
    paths: string[];
    approval: unknown;
  },
) {
  const { plan, paths, approval } = effect;
  const bridgePlan = "profile" in plan;
  return async (receipt: unknown) => {
    await authority.assertCurrent();
    const validation = await lintRepositoryKnowledge(
      context.storage.paths.repositoryRoot,
      bridgePlan ? { allowTransactionPlanId: plan.planId } : {},
    );
    if (validation.coverage !== "complete" || !validation.valid)
      throw new KnowledgeConvergenceRuntimeError("knowledge_lint_invalid");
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
}

/** The stage result of the next ordered lifecycle effect, or `null` when none applies now. */
export async function applyOrderedLifecyclePlan(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  assertLease: () => void,
): Promise<KnowledgeConvergenceStageResult | null> {
  const root = context.storage.paths.repositoryRoot;
  const plan = await nextOrderedLifecyclePlan(context, state);
  if (plan === null) return null;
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
          stage: "lifecycle_verification",
          kind: "instruction_bridge",
          plan,
        })
      : null;
  if (parkedUserOwned !== null) return parkedUserOwned;
  return withConvergenceAssignment({
    storage: context.storage,
    provider: context.provider,
    stage: "lifecycle_verification",
    role: "writer",
    state,
    paths,
    writeScope: reviewed ? "reviewed_plan" : "delegation_roots",
    assertLease,
    run: async (authority) => {
      if (
        (!reviewed &&
          paths.some(
            (path) =>
              !convergenceManagedKnowledgePath(path) &&
              !pathWithinConvergenceRoots(path, [
                ...authority.delegation.canonicalRoots,
                ...authority.delegation.normalizationRoots,
              ]),
          )) ||
        approval?.reviewerAgentId === authority.agent.agentId
      )
        throw new KnowledgeConvergenceRuntimeError("knowledge_authority_unavailable");
      // ADR-0561 and ADR-0610: every effect applies only when it can land as its own commit on
      // the base branch over clean user files.
      const hold = await knowledgeEffectPreflight(root, paths, { generated: approval === null });
      if (hold !== null)
        return waitForLifecycleEffect({ context, state, planId: plan.planId, hold });
      await authority.assertCurrent();
      context.assertSourceExact(state);
      const record = orderedEffectRecorder(context, state, authority, { plan, paths, approval });
      const apply = async () =>
        bridgePlan
          ? await applyKnowledgeInstructionBridgePlan({
              plan,
              now: new Date(),
              recordApplied: record,
              ...(plan.status === "review_required"
                ? { approvedOperationId: plan.operationId, approvedHash: plan.approvalHash }
                : {}),
            })
          : await applyKnowledgeMigrationPlan(plan, new Date(), record);
      const { receipt, commit } = await applyLifecycleEffect({
        repositoryRoot: root,
        paths,
        notice: bridgePlan
          ? lifecycleEffectNotice(plan, lifecycleCrossCheck(approval))
          : knowledgeMigrationNotice(plan.planId),
        generated: approval === null,
        apply,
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
