// The knowledge move Lervo makes by itself (ADR-0935): a repository whose knowledge is still in its
// files gets it into this host's store, so owner rules are delivered and upkeep runs there. It
// changes no repository file; the cleanup that does stays with `lervo upgrade --knowledge-store`.
import {
  automaticKnowledgeMoveHold,
  knowledgeStoreMigrationGate,
  moveKnowledgeToHostStore,
  planKnowledgeStoreMigration,
  type KnowledgeHostMoveResult,
  type KnowledgeStoreMigrationContext,
} from "@lervo/repository-knowledge-runtime";

import {
  withKnowledgeStoreContext,
  type KnowledgeStoreStage,
  type KnowledgeStoreStageOptions,
} from "./upgrade-knowledge-store-context.js";

const PLAN_FAILED = "knowledge_store_migration_plan_failed";
const MOVE_FAILED = "knowledge_store_migration_failed";

/** The command that also commits or proposes the cleanup of the moved files. */
export const KNOWLEDGE_CLEANUP_COMMAND = "lervo upgrade --apply --knowledge-store";

export function knowledgeRestoreCommand(planId: string): string {
  return `lervo knowledge store restore --plan ${planId}`;
}

/** The failure's own code, or `fallback` when it carries none. */
function failureCode(error: unknown, fallback: string): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[a-z][a-z0-9_]*$/u.test(code) ? code : fallback;
}

/** The stage's reason and blocker when the plan itself could not be made. */
export function knowledgePlanFailure(
  error: unknown,
): Pick<KnowledgeStoreStage, "reason" | "blockers"> {
  const message = error instanceof Error ? error.message : String(error);
  return { reason: PLAN_FAILED, blockers: [{ code: failureCode(error, PLAN_FAILED), message }] };
}

/**
 * Whether Lervo would move a repository whose knowledge is still in its files. An open condition
 * defers it to the run that meets it. A restored repository, one whose policy names a store this
 * host lacks, or a folder outside Git waits for its owner. A blocker, or a base branch Lervo cannot read, is Lervo debt.
 */
export async function inspectKnowledgeHostMove(
  context: KnowledgeStoreMigrationContext,
): Promise<KnowledgeStoreStage> {
  const idle = {
    requested: false,
    authority: "repository" as const,
    planId: null,
    blockers: [],
  };
  const hold = await automaticKnowledgeMoveHold(context.storage, context.repositoryRoot);
  if (hold !== null) return { ...idle, disposition: "current", reason: hold };
  const gate = knowledgeStoreMigrationGate(context.storage, context);
  if (gate !== null) return { ...idle, disposition: "deferred", reason: gate.code };
  try {
    const { blockers } = await planKnowledgeStoreMigration(context, { record: false });
    if (blockers.length === 0)
      return { ...idle, disposition: "safe_apply", reason: "knowledge_store_migration_ready" };
    return {
      ...idle,
      disposition: "lervo_debt",
      reason: "knowledge_store_migration_blocked",
      blockers: blockers.map(({ code, path }) => ({ code, path })),
    };
  } catch (error) {
    return { ...idle, disposition: "lervo_debt", ...knowledgePlanFailure(error) };
  }
}

export type KnowledgeHostMoveOutcome =
  | { status: "moved"; result: KnowledgeHostMoveResult }
  | { status: "failed"; code: string; message: string };

/** Moves and verifies, or finishes a move that stopped before its verify. Never throws. */
export async function applyKnowledgeHostMove(
  repositoryRoot: string,
  options: KnowledgeStoreStageOptions = {},
): Promise<KnowledgeHostMoveOutcome> {
  try {
    const result = await withKnowledgeStoreContext(
      repositoryRoot,
      options,
      moveKnowledgeToHostStore,
    );
    return { status: "moved", result };
  } catch (error) {
    return {
      status: "failed",
      code: failureCode(error, MOVE_FAILED),
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/** The verify checks that failed; empty when the move holds. */
export function failedMoveChecks(result: KnowledgeHostMoveResult): string[] {
  return result.verification.checks
    .filter((check) => check.result === "failed")
    .map((check) => check.checkId);
}

/** What Lervo did, and what it left alone; a failed check is never reported as a clean move. */
export function knowledgeHostMoveNotice(result: KnowledgeHostMoveResult): string {
  const failed = failedMoveChecks(result);
  const plan = `plan ${result.planId} (store v${result.storeVersion})`;
  if (failed.length > 0)
    return `Verification FAILED (${failed.join(", ")}) after Lervo copied this repository's knowledge to this host's store under ${plan}. No repository file changed; restore is the way back.`;
  const kept = `Lervo now keeps this repository's knowledge in this host's store under ${plan}`;
  if (result.movedItemCount === 0)
    return `${kept}. The repository had no knowledge file to copy, and no repository file changed.`;
  return `${kept}: ${result.movedItemCount} file(s) copied after a byte-exact backup. No repository file changed; ${KNOWLEDGE_CLEANUP_COMMAND} removes the copied files from the repository.`;
}
