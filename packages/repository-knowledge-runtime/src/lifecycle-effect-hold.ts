import {
  canonicalJson,
  normalizedConvergenceFailure,
  sha256,
  type EffectApply,
  type KnowledgeConvergenceInput,
  type KnowledgeConvergenceStageResult,
  type PlannedWrites,
} from "@lervo/repository-knowledge";

import { obligationParkedSources, type ParkedConvergenceSource } from "./convergence-parking.js";
import { loadConvergenceDelegation } from "./delegation.js";
import { userContentOutsideRoots } from "./lifecycle-plan-scope.js";
import {
  applyCommittedKnowledgeEffect,
  type KnowledgeEffectHold,
} from "./knowledge-effect-guard.js";
import type { KnowledgeEffectNotice } from "./knowledge-effect-commit.js";
import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { parkLifecyclePlan, type LifecyclePlanKind } from "./lifecycle-plan-parking.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import { completeConvergenceStage, waitingConvergenceStage } from "./stage-receipt.js";
import { convergenceSourceObservation } from "./source-observation.js";

/** The most user-owned paths a parked plan's rationale names. */
const RATIONALE_PATH_LIMIT = 4;

function userOwnedPlanRationale(planId: string, userOwned: readonly string[]): string {
  const paths = userOwned.slice(0, RATIONALE_PATH_LIMIT).join(", ");
  return `The plan rewrites user-owned bytes outside the delegated roots (${paths}); Lervo never applies that on its own, and lervo migrate knowledge --apply ${planId} applies it for the owner.`;
}

/**
 * AGENTS.md invariant 5 under ADR-0561: a reviewed lifecycle plan that would rewrite user-owned
 * bytes outside the delegated roots is parked by its exact hash as Lervo debt. The owner can apply
 * it with `lervo migrate knowledge --apply <plan-id>`; a changed plan is considered again.
 */
export function parkedWithUserOwnedPlan(
  state: KnowledgeConvergenceInput,
  plan: {
    kind: LifecyclePlanKind;
    planId: string;
    planHash: string;
    userOwned: readonly string[];
  },
): ParkedConvergenceSource[] {
  return parkLifecyclePlan(
    obligationParkedSources(state),
    plan.kind,
    {
      planHash: plan.planHash,
      rationale: userOwnedPlanRationale(plan.planId, plan.userOwned),
    },
    "user_owned_content",
  );
}

/**
 * ADR-1213: a plan that writes only what an agent declined for these committed bytes waits too. The
 * reason says why; the rationale only names the declined paths.
 */
export function parkedWithDeclinedPlan(
  state: KnowledgeConvergenceInput,
  plan: { kind: LifecyclePlanKind; planHash: string; declined: readonly string[] },
): ParkedConvergenceSource[] {
  return parkLifecyclePlan(
    obligationParkedSources(state),
    plan.kind,
    {
      planHash: plan.planHash,
      rationale: plan.declined.slice(0, RATIONALE_PATH_LIMIT).join(", "),
    },
    "proposal_declined",
  );
}

/**
 * ADR-0561: a reviewed effect that cannot land as its own commit, or that would commit a user's
 * uncommitted edit, waits as Lervo debt until the sources change.
 */
export function waitForLifecycleEffect(input: {
  context: ConvergenceRuntimeContext;
  state: KnowledgeConvergenceInput;
  planId: string;
  hold: KnowledgeEffectHold;
}): Promise<KnowledgeConvergenceStageResult> {
  return waitingConvergenceStage({
    artifacts: input.context.storage.artifacts,
    state: input.state,
    kind: "attention_required",
    reason: "knowledge_lifecycle_blocked",
    dependency: {
      kind: "lifecycle_plan",
      snapshotHash: input.state.snapshotHash,
      planId: input.planId,
      hold: input.hold,
    },
  });
}

/**
 * Ends the final stage by parking a reviewed plan that rewrites user-owned bytes outside the roots
 * the owner delegated, or returns null when it stays inside them.
 */
export async function parkedForUserOwnedContent(input: {
  context: ConvergenceRuntimeContext;
  state: KnowledgeConvergenceInput;
  kind: LifecyclePlanKind;
  plan: {
    planId: string;
    operations: ReadonlyArray<{
      path: string;
      action: string;
      destinationPath?: string;
      ownership?: string;
    }>;
  };
}): Promise<KnowledgeConvergenceStageResult | null> {
  const delegated = await loadConvergenceDelegation(
    input.context.storage.paths.repositoryRoot,
  ).catch(() => null);
  const userOwned = userContentOutsideRoots(input.plan, [
    ...(delegated?.delegation.canonicalRoots ?? []),
    ...(delegated?.delegation.normalizationRoots ?? []),
  ]);
  if (userOwned.length === 0) return null;
  const planHash = sha256(canonicalJson(input.plan));
  return completeConvergenceStage({
    sources: convergenceSourceObservation(input.context),
    artifacts: input.context.storage.artifacts,
    state: input.state,
    stage: "lifecycle_verification",
    nextStage: "lifecycle_verification",
    stageData: {
      parkedSources: parkedWithUserOwnedPlan(input.state, {
        kind: input.kind,
        planId: input.plan.planId,
        planHash,
        userOwned,
      }),
    },
    proof: { status: "lifecycle_plan_parked", planKind: input.kind, planHash },
  });
}

/**
 * ADR-0561 and ADR-0708: applies a lifecycle plan in a convergence view, where harvest turns it
 * into proposals; it commits nothing there. Only a command a person or agent runs in a checkout
 * makes it a commit, the undo point its notice names (ADR-0610). A reviewed plan's notice names its reviewer; an unreviewed one names why no cross-check
 * was needed. A commit that does not land restores every changed path, so nothing stays applied
 * as an uncommitted change in the owner's checkout.
 */
export async function applyLifecycleEffect<T>(input: {
  repositoryRoot: string;
  writes: PlannedWrites;
  notice: KnowledgeEffectNotice;
  /** An unreviewed plan, which applies as is where no commit can protect anything. */
  generated: boolean;
  apply: EffectApply<T>;
  assertCurrent: () => Promise<void>;
}): Promise<{ receipt: T; commit: { before: string; after: string } | null }> {
  const effect = await applyCommittedKnowledgeEffect({
    repositoryRoot: input.repositoryRoot,
    writes: input.writes,
    notice: input.notice,
    generated: input.generated,
    apply: async (onWritesKept) => {
      const applied = await input.apply(onWritesKept);
      onWritesKept();
      await input.assertCurrent();
      return applied;
    },
  }).catch((error: unknown) => {
    // A failure that already names itself, such as the suite's, keeps its code and evidence: only
    // what no stage can classify becomes a failed apply, with its cause.
    if (normalizedConvergenceFailure(error) !== "knowledge_stage_failure_unclassified") throw error;
    throw new KnowledgeConvergenceRuntimeError("knowledge_apply_failed", { cause: error });
  });
  return {
    receipt: effect.receipt,
    commit: effect.commit.status === "committed" ? effect.commit : null,
  };
}
