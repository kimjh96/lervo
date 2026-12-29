// A project starts with its knowledge in this host's store (ADR-0935), so the owner's rules are
// kept and delivered from its first conversation instead of after somebody runs a move command.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { initialKnowledgePolicyText, lervoRelativePaths, writeAtomically } from "@lervo/project";
import { withPolicyKnowledgeAuthority } from "@lervo/repository-knowledge";
import { knowledgeStoreMigrationStatus } from "@lervo/repository-knowledge-runtime";

import { noticeEffect } from "./effect-notice.js";
import { activateLocalEventWriter } from "./event-writer-activation-stage.js";
import {
  applyKnowledgeHostMove,
  failedMoveChecks,
  knowledgeRestoreCommand,
} from "./knowledge-store-host-move-stage.js";
import {
  withKnowledgeStoreContext,
  type KnowledgeStoreStageOptions,
} from "./upgrade-knowledge-store-context.js";
import {
  inspectKnowledgeStoreStage,
  KNOWLEDGE_CLEANUP_PENDING,
  KNOWLEDGE_IN_STORE,
  KNOWLEDGE_VERIFICATION_FAILED,
} from "./upgrade-knowledge-store-stage.js";

/**
 * What happens to the policy file of a project with nothing to clean up. `name_when_initial`: it
 * names the store when it still is the text `lervo init` writes, whichever run wrote it, so no
 * cleanup is left for later. `leave`: the file stays as it is, as in a clone somebody else set up.
 */
export type OnboardedPolicy = "name_when_initial" | "leave";

/** The knowledge is in the store, and the policy file that should say so could not be written. */
export const KNOWLEDGE_POLICY_NOT_NAMED = "knowledge_store_policy_not_written";

export interface KnowledgeStoreOnboarding {
  /** `waiting`: the knowledge is still in the repository's files; `code` says why. */
  status: "store" | "waiting";
  code: string;
  movedItemCount: number;
  planId: string | null;
}

/**
 * Moves the project's knowledge to this host's store when Lervo may do so by itself. A failure
 * never fails the caller: it is returned, and attention keeps naming the project until it moves.
 */
export async function onboardKnowledgeStore(
  repositoryRoot: string,
  input: { policy: OnboardedPolicy },
  options: KnowledgeStoreStageOptions = {},
): Promise<KnowledgeStoreOnboarding> {
  const waiting = (code: string): KnowledgeStoreOnboarding => ({
    status: "waiting",
    code,
    movedItemCount: 0,
    planId: null,
  });
  try {
    const writer = await activateLocalEventWriter(repositoryRoot);
    const stage = await inspectKnowledgeStoreStage(repositoryRoot, false, options);
    if (stage.disposition !== "safe_apply") {
      if (stage.authority === "store") {
        const code =
          input.policy === "name_when_initial" &&
          stage.reason === KNOWLEDGE_CLEANUP_PENDING &&
          (await movedNoFile(repositoryRoot, options))
            ? await nameTheStoreInInitialPolicy(repositoryRoot, stage.reason)
            : stage.reason;
        return { status: "store", code, movedItemCount: 0, planId: stage.planId };
      }
      // The writer's own hold is why the move's condition is open.
      return waiting(writer.status === "held" ? writer.code : stage.reason);
    }
    const outcome = await applyKnowledgeHostMove(repositoryRoot, options);
    if (outcome.status === "failed") return waiting(outcome.code);
    const { planId, movedItemCount } = outcome.result;
    const verified = failedMoveChecks(outcome.result).length === 0;
    let code = verified ? KNOWLEDGE_IN_STORE : KNOWLEDGE_VERIFICATION_FAILED;
    if (movedItemCount > 0)
      await noticeEffect({
        repositoryRoot,
        effect: "knowledge_store_move",
        subject: planId,
        targets: ["knowledge_store"],
        reason: "project_knowledge_in_repository_files",
        reviewers: ["knowledge_store_verify"],
        verdict: verified ? "verified" : "failed",
        undo: knowledgeRestoreCommand(planId),
      });
    else if (verified && input.policy === "name_when_initial")
      code = await nameTheStoreInInitialPolicy(repositoryRoot, code);
    return { status: "store", code, movedItemCount, planId };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return waiting(typeof code === "string" ? code : "knowledge_store_onboarding_failed");
  }
}

/** Whether the applied plan took no file, so the policy's line is all its cleanup would change. */
function movedNoFile(
  repositoryRoot: string,
  options: KnowledgeStoreStageOptions,
): Promise<boolean> {
  return withKnowledgeStoreContext(repositoryRoot, options, async ({ storage }) => {
    const { appliedPlanId, plans } = knowledgeStoreMigrationStatus(storage);
    return plans.find((plan) => plan.planId === appliedPlanId)?.itemCount === 0;
  });
}

/**
 * Names the store in a policy that is still `lervo init`'s own text, and returns the project's
 * code: `otherwise` for a policy with other bytes, which stays. The knowledge has already moved, so
 * a file that cannot be written now is its own code, and the next `lervo init` writes it. A cycle
 * may read the policy at any moment (ADR-0987), so it never sees half of one.
 */
async function nameTheStoreInInitialPolicy(
  repositoryRoot: string,
  otherwise: string,
): Promise<string> {
  const path = join(repositoryRoot, lervoRelativePaths.knowledgePolicy);
  try {
    if ((await readFile(path, "utf8")) !== initialKnowledgePolicyText) return otherwise;
    await writeAtomically(path, withPolicyKnowledgeAuthority(initialKnowledgePolicyText, "store"));
    return KNOWLEDGE_IN_STORE;
  } catch {
    return KNOWLEDGE_POLICY_NOT_NAMED;
  }
}
