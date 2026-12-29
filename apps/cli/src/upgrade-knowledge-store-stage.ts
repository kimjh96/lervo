// The `lervo upgrade` knowledge-store step (ADR-0687 "Migration and rollback", ADR-0935). A routine
// upgrade moves a repository's knowledge into this host's store and changes no repository file.
// The cleanup that removes the moved files is a repository change, so it runs only when an agent
// asks for it with `--knowledge-store`, one repository at a time, after posting its plan.
import {
  applyKnowledgeStoreMigration,
  knowledgeCleanupPending,
  knowledgeCleanupProposed,
  knowledgeStoreMigrationGate,
  knowledgeStoreMigrationStatus,
  planKnowledgeStoreMigration,
  type KnowledgeStoreMigrationApplyResult,
  type KnowledgeStoreMigrationContext,
} from "@lervo/repository-knowledge-runtime";

import {
  applyKnowledgeHostMove,
  inspectKnowledgeHostMove,
  knowledgeHostMoveNotice,
  knowledgePlanFailure,
  knowledgeRestoreCommand,
} from "./knowledge-store-host-move-stage.js";
import type { UpgradeReceipt } from "./upgrade-format.js";
import {
  withKnowledgeStoreContext,
  type KnowledgeStoreStage,
  type KnowledgeStoreStageOptions,
} from "./upgrade-knowledge-store-context.js";
import type { RepositoryUpgradePlan } from "./upgrade-plan.js";

export type { KnowledgeStoreStage, KnowledgeStoreStageOptions };

/** The store has the knowledge, and nothing of the move is left. */
export const KNOWLEDGE_IN_STORE = "store_authority";
/** The store has the knowledge, and the moved files wait for a request to remove them. */
export const KNOWLEDGE_CLEANUP_PENDING = "knowledge_store_cleanup_pending";
/** The store has the knowledge, and a check of the move against its plan failed. */
export const KNOWLEDGE_VERIFICATION_FAILED = "knowledge_store_verification_failed";
/** The store has the knowledge, and this run was asked to remove the moved files. */
const KNOWLEDGE_CLEANUP_RESUME = "knowledge_store_cleanup_resume";
/** The store has the knowledge, and the pull request that removes the moved files waits to merge. */
const KNOWLEDGE_CLEANUP_PROPOSED = "knowledge_store_cleanup_proposed";
/** A move stopped before its checks ran; the upgrade goes on from there. */
const KNOWLEDGE_MIGRATION_RESUME = "knowledge_store_migration_resume";
/** The move cannot start; the blockers say why. */
const KNOWLEDGE_MIGRATION_BLOCKED = "knowledge_store_migration_blocked";
/** The move can start. */
const KNOWLEDGE_MIGRATION_READY = "knowledge_store_migration_ready";
/** The forge did not say whether the cleanup pull request exists. */
const FORGE_UNREADABLE = "knowledge_store_forge_unreadable";

/**
 * Where the moved files' removal stands: `none` is left, it waits for a request (`pending`), its
 * pull request waits to merge (`proposed`), this run was asked to make it (`wanted`), or the forge
 * did not answer (`forgeFailure`).
 */
type KnowledgeCleanup = "none" | "pending" | "proposed" | "wanted" | { forgeFailure: string };

async function knowledgeCleanup(
  context: KnowledgeStoreMigrationContext,
  requested: boolean,
): Promise<KnowledgeCleanup> {
  if (!(await knowledgeCleanupPending(context.storage, context.repositoryRoot))) return "none";
  // Only a request asks the forge, so a routine upgrade needs no sign-in.
  if (!requested) return "pending";
  // The store's plan was read just above, so what fails here is the forge.
  return knowledgeCleanupProposed(context).then(
    (proposed) => (proposed ? "proposed" : "wanted"),
    (error: unknown) => ({ forgeFailure: error instanceof Error ? error.message : String(error) }),
  );
}

/**
 * The stage of a moved repository, from its applied plan's current cycle. A move that stopped
 * before its verify resumes: unasked, it only verifies; asked, it also finishes the cleanup. A
 * local plan verifies before it commits its cleanup, so `verified` alone does not mean the moved
 * files left the checkout. Unasked, that cleanup is not debt: the store has the
 * knowledge and readers use it, and only an agent's request changes the repository's files.
 */
function movedStage(
  status: ReturnType<typeof knowledgeStoreMigrationStatus>,
  requested: boolean,
  cleanup: KnowledgeCleanup,
): KnowledgeStoreStage {
  const plan = status.plans.find((record) => record.planId === status.appliedPlanId);
  const phases = plan?.phases ?? [];
  const cycle = phases.slice(phases.findLastIndex((phase) => phase.phase === "applied"));
  const verified = cycle.filter((phase) => phase.phase === "verified").at(-1);
  const failed = verified?.checks?.filter((check) => check.result === "failed") ?? [];
  const base = { requested, authority: "store" as const, planId: status.appliedPlanId };
  if (verified === undefined)
    return {
      ...base,
      disposition: "safe_apply",
      reason: KNOWLEDGE_MIGRATION_RESUME,
      blockers: [],
    };
  if (failed.length > 0)
    return {
      ...base,
      disposition: "lervo_debt",
      reason: KNOWLEDGE_VERIFICATION_FAILED,
      blockers: failed.map((check) => ({ code: `knowledge_store_check_${check.checkId}_failed` })),
    };
  if (typeof cleanup === "object")
    return {
      ...base,
      disposition: "blocked",
      reason: FORGE_UNREADABLE,
      blockers: [{ code: FORGE_UNREADABLE, message: cleanup.forgeFailure }],
    };
  if (cleanup === "wanted")
    return {
      ...base,
      disposition: "safe_apply",
      reason: KNOWLEDGE_CLEANUP_RESUME,
      blockers: [],
    };
  if (cleanup !== "none")
    return {
      ...base,
      disposition: "current",
      reason: cleanup === "pending" ? KNOWLEDGE_CLEANUP_PENDING : KNOWLEDGE_CLEANUP_PROPOSED,
      blockers: [],
    };
  return { ...base, disposition: "current", reason: KNOWLEDGE_IN_STORE, blockers: [] };
}

/**
 * Inspects the step. It reads the store, and for a repository that has not moved also plans
 * read-only (the base branch, open publication pull requests); it records nothing.
 */
export async function inspectKnowledgeStoreStage(
  repositoryRoot: string,
  requested: boolean,
  options: KnowledgeStoreStageOptions = {},
): Promise<KnowledgeStoreStage> {
  try {
    return await withKnowledgeStoreContext(repositoryRoot, options, async (context) => {
      const status = knowledgeStoreMigrationStatus(context.storage);
      if (status.authority === "store")
        return movedStage(status, requested, await knowledgeCleanup(context, requested));
      if (!requested) return inspectKnowledgeHostMove(context);
      const idle = { requested, authority: "repository" as const, planId: null, blockers: [] };
      const gate = knowledgeStoreMigrationGate(context.storage, context);
      if (gate !== null) return { ...idle, disposition: "lervo_debt", reason: gate.code };
      const planned = await planKnowledgeStoreMigration(context, { record: false }).catch(
        (error: unknown) => ({ failure: knowledgePlanFailure(error) }),
      );
      if ("failure" in planned) return { ...idle, disposition: "blocked", ...planned.failure };
      if (planned.blockers.length > 0)
        return {
          ...idle,
          disposition: "blocked",
          reason: KNOWLEDGE_MIGRATION_BLOCKED,
          planId: planned.plan.planId,
          blockers: planned.blockers.map((blocker) => ({ code: blocker.code, path: blocker.path })),
        };
      return {
        ...idle,
        disposition: "safe_apply",
        reason: KNOWLEDGE_MIGRATION_READY,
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
  return withKnowledgeStoreContext(repositoryRoot, options, (context) =>
    applyKnowledgeStoreMigration(context, stage.planId === null ? {} : { planId: stage.planId }),
  );
}

/** The move Lervo makes by itself. A failure is this step's own, so the rest of the run goes on. */
async function applyHostMoveStep(
  repositoryRoot: string,
  run: Pick<UpgradeReceipt, "appliedStages" | "skippedStages" | "notices">,
  options: KnowledgeStoreStageOptions,
): Promise<void> {
  const outcome = await applyKnowledgeHostMove(repositoryRoot, options);
  if (outcome.status === "failed") {
    run.skippedStages.push({ stage: "knowledge_store", reason: outcome.code });
    return;
  }
  run.appliedStages.push("knowledge_store");
  run.notices.push({
    stage: "knowledge_store",
    summary: knowledgeHostMoveNotice(outcome.result),
    undo: knowledgeRestoreCommand(outcome.result.planId),
  });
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
  const stage =
    approvedStage.disposition === "deferred"
      ? await inspectKnowledgeStoreStage(approved.repositoryRoot, approvedStage.requested, options)
      : approvedStage;
  if (stage.disposition !== "safe_apply") {
    if (stage.disposition !== "current")
      run.skippedStages.push({ stage: "knowledge_store", reason: stage.reason });
    return;
  }
  await run.confirmExclusion("knowledge_store");
  if (!stage.requested) {
    await applyHostMoveStep(approved.repositoryRoot, run, options);
    return;
  }
  const applied = await applyKnowledgeStoreStage(approved.repositoryRoot, stage, options);
  run.appliedStages.push("knowledge_store");
  run.notices.push({
    stage: "knowledge_store",
    summary: knowledgeStoreNotice(applied),
    undo: knowledgeRestoreCommand(applied.planId),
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
