// The `lervo upgrade` knowledge-store step (ADR-0687 "Migration and rollback", rollout step 5).
// The step runs only when asked for with `--knowledge-store`: Sena migrates one repository at a
// time, lervo first, after posting its plan, so a host follower's routine upgrade never moves a
// repository on its own. Without the flag the stage only reports where the repository's
// knowledge is.
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  applyKnowledgeStoreMigration,
  ghKnowledgeStoreMigrationForge,
  knowledgeLocalCleanupPending,
  knowledgeStoreMigrationGate,
  knowledgeStoreMigrationStatus,
  planKnowledgeStoreMigration,
  type KnowledgeStoreMigrationApplyResult,
  type KnowledgeStoreMigrationContext,
} from "@lervo/repository-knowledge-runtime";

import type { UpgradeReceipt } from "./upgrade-format.js";
import type { RepositoryUpgradePlan } from "./upgrade-plan.js";
import type { UpgradeStageBlocker } from "./upgrade-stage-inspection.js";
import type { StageDisposition } from "./upgrade-stage-policy.js";
import { resolveCommandRoots } from "./terminal-roots.js";

export interface KnowledgeStoreStage {
  disposition: StageDisposition;
  reason: string;
  /** Whether this run was asked to migrate (`--knowledge-store`). */
  requested: boolean;
  authority: "repository" | "store" | null;
  /** The plan an apply would run, or the plan the store authority came from. */
  planId: string | null;
  blockers: UpgradeStageBlocker[];
}

/** What tests stand in for: the forge, and the rollout gate. The CLI passes none. */
export type KnowledgeStoreStageOptions = Partial<
  Pick<
    KnowledgeStoreMigrationContext,
    "forge" | "now" | "convergenceProposalsStored" | "restoreReady" | "proposalOfferingReady"
  >
>;

async function withContext<T>(
  repositoryRoot: string,
  options: KnowledgeStoreStageOptions,
  use: (context: KnowledgeStoreMigrationContext) => Promise<T>,
): Promise<T> {
  const roots = await resolveCommandRoots(repositoryRoot);
  const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
  try {
    return await use({
      repositoryRoot: roots.executionRoot,
      evidenceRoot: roots.evidenceRoot,
      storage,
      forge: ghKnowledgeStoreMigrationForge(roots.executionRoot),
      ...options,
    });
  } finally {
    await storage.close();
  }
}

/**
 * The stage of a moved repository, from its applied plan's current cycle. An apply that stopped
 * before its verify, such as one interrupted after `applied`, resumes when the step is asked for:
 * apply finishes the forge steps and verifies. So does a local plan that verified but whose
 * cleanup commit waited (`cleanupPending`): it verifies before it commits, so `verified` alone
 * does not mean the moved files left the checkout. Unasked, each waits as Lervo debt.
 */
function movedStage(
  status: ReturnType<typeof knowledgeStoreMigrationStatus>,
  requested: boolean,
  cleanupPending: boolean,
): KnowledgeStoreStage {
  const plan = status.plans.find((record) => record.planId === status.appliedPlanId);
  const phases = plan?.phases ?? [];
  const cycle = phases.slice(phases.findLastIndex((phase) => phase.phase === "applied"));
  const verified = cycle.filter((phase) => phase.phase === "verified").at(-1);
  const failed = verified?.checks?.filter((check) => check.result === "failed") ?? [];
  const base = { requested, authority: "store" as const, planId: status.appliedPlanId };
  if (verified === undefined)
    return requested
      ? {
          ...base,
          disposition: "safe_apply",
          reason: "knowledge_store_migration_resume",
          blockers: [],
        }
      : {
          ...base,
          disposition: "lervo_debt",
          reason: "knowledge_store_verification_pending",
          blockers: [],
        };
  if (failed.length > 0)
    return {
      ...base,
      disposition: "lervo_debt",
      reason: "knowledge_store_verification_failed",
      blockers: failed.map((check) => ({ code: `knowledge_store_check_${check.checkId}_failed` })),
    };
  if (cleanupPending)
    return requested
      ? {
          ...base,
          disposition: "safe_apply",
          reason: "knowledge_store_cleanup_resume",
          blockers: [],
        }
      : {
          ...base,
          disposition: "lervo_debt",
          reason: "knowledge_store_cleanup_pending",
          blockers: [],
        };
  return { ...base, disposition: "current", reason: "store_authority", blockers: [] };
}

/**
 * Inspects the step. It reads the store, and with `requested` also plans read-only (the base
 * branch, open publication pull requests); it records nothing.
 */
export async function inspectKnowledgeStoreStage(
  repositoryRoot: string,
  requested: boolean,
  options: KnowledgeStoreStageOptions = {},
): Promise<KnowledgeStoreStage> {
  try {
    return await withContext(repositoryRoot, options, async (context) => {
      const status = knowledgeStoreMigrationStatus(context.storage);
      if (status.authority === "store")
        return movedStage(
          status,
          requested,
          await knowledgeLocalCleanupPending(context.storage, context.repositoryRoot),
        );
      const idle = { requested, authority: "repository" as const, planId: null, blockers: [] };
      if (!requested)
        return { ...idle, disposition: "current", reason: "knowledge_store_not_requested" };
      const gate = knowledgeStoreMigrationGate(context.storage, context);
      if (gate !== null) return { ...idle, disposition: "lervo_debt", reason: gate.code };
      const planned = await planKnowledgeStoreMigration(context, { record: false });
      if (planned.blockers.length > 0)
        return {
          ...idle,
          disposition: "blocked",
          reason: "knowledge_store_migration_blocked",
          planId: planned.plan.planId,
          blockers: planned.blockers.map((blocker) => ({ code: blocker.code, path: blocker.path })),
        };
      return {
        ...idle,
        disposition: "safe_apply",
        reason: "knowledge_store_migration_ready",
        planId: planned.plan.planId,
      };
    });
  } catch (error) {
    // A store this checkout cannot open leaves the step unknown, never `current`.
    // Unasked, it only shows the reason; asked, it blocks the step it cannot check.
    return {
      disposition: requested ? "blocked" : "deferred",
      reason: "knowledge_store_unreadable",
      requested,
      authority: null,
      planId: null,
      blockers: [
        {
          code: "knowledge_store_unreadable",
          message: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
}

/** Applies the plan the stage inspected; the migration refuses when planning again differs. */
export function applyKnowledgeStoreStage(
  repositoryRoot: string,
  stage: KnowledgeStoreStage,
  options: KnowledgeStoreStageOptions = {},
): Promise<KnowledgeStoreMigrationApplyResult> {
  return withContext(repositoryRoot, options, (context) =>
    applyKnowledgeStoreMigration(context, stage.planId === null ? {} : { planId: stage.planId }),
  );
}

/**
 * Runs the step inside the upgrade's exclusive window. A stage deferred behind the event writer
 * inspects itself again, because this run may have just activated it.
 */
export async function applyKnowledgeStoreStep(
  approved: Pick<RepositoryUpgradePlan, "repositoryRoot" | "stages">,
  run: {
    confirmExclusion: (nextStage: "knowledge_store") => Promise<void>;
    appliedStages: string[];
    skippedStages: UpgradeReceipt["skippedStages"];
    notices: UpgradeReceipt["notices"];
  },
  options: KnowledgeStoreStageOptions = {},
): Promise<void> {
  const approvedStage = approved.stages.knowledgeStore;
  if (!approvedStage.requested) return;
  const stage =
    approvedStage.disposition === "deferred"
      ? await inspectKnowledgeStoreStage(approved.repositoryRoot, true, options)
      : approvedStage;
  if (stage.disposition !== "safe_apply") {
    if (stage.disposition !== "current")
      run.skippedStages.push({ stage: "knowledge_store", reason: stage.reason });
    return;
  }
  await run.confirmExclusion("knowledge_store");
  const applied = await applyKnowledgeStoreStage(approved.repositoryRoot, stage, options);
  run.appliedStages.push("knowledge_store");
  run.notices.push({
    stage: "knowledge_store",
    summary: knowledgeStoreNotice(applied),
    undo: `lervo knowledge store restore --plan ${applied.planId}`,
  });
}

/**
 * What the run says it did. A failed verify check is reported as failed in this same run, never as
 * a clean move (rule_71ba2fb3): the authority stays `store`, and restore is the way back.
 */
export function knowledgeStoreNotice(applied: KnowledgeStoreMigrationApplyResult): string {
  const cleanup =
    applied.cleanupPullRequest !== null
      ? `cleanup pull request #${applied.cleanupPullRequest.number}`
      : `cleanup commit ${applied.cleanupCommit?.slice(0, 12) ?? "none"} on the checkout's own base, nothing pushed${applied.linkProposals.length === 0 ? "" : `; links to moved files in ${applied.linkProposals.length} document(s) you own wait in a proposal`}`;
  const moved = `Moved this repository's Lervo knowledge to the Lervo store under plan ${applied.planId} (store v${applied.storeVersion}) after a byte-exact backup; ${cleanup}.`;
  const failed = applied.verification.checks
    .filter((check) => check.result === "failed")
    .map((check) => check.checkId);
  if (failed.length === 0) return moved;
  return `Verification FAILED (${failed.join(", ")}) after moving this repository's Lervo knowledge to the Lervo store under plan ${applied.planId} (store v${applied.storeVersion}). ${applied.cleanupPullRequest === null ? "No cleanup was committed" : `Do not merge cleanup pull request #${applied.cleanupPullRequest.number}`}; restore is the way back.`;
}
