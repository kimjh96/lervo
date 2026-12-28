// A project starts with its knowledge in this host's store (ADR-0935), so the owner's rules are
// kept and delivered from its first conversation instead of after somebody runs a move command.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { initialKnowledgePolicyText, lervoRelativePaths, writeAtomically } from "@lervo/project";
import { withPolicyKnowledgeAuthority } from "@lervo/repository-knowledge";

import { noticeEffect } from "./effect-notice.js";
import { activateLocalEventWriter } from "./event-writer-activation-stage.js";
import {
  applyKnowledgeHostMove,
  failedMoveChecks,
  knowledgeRestoreCommand,
} from "./knowledge-store-host-move-stage.js";
import type { KnowledgeStoreStageOptions } from "./upgrade-knowledge-store-context.js";
import { inspectKnowledgeStoreStage } from "./upgrade-knowledge-store-stage.js";

/**
 * What happens to the policy file of a project with nothing to clean up. `name_when_initial`: it
 * names the store when it still is the text `lervo init` writes, whichever run wrote it, so no
 * cleanup is left for later. `leave`: the file stays as it is, as in a clone somebody else set up.
 */
export type OnboardedPolicy = "name_when_initial" | "leave";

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
      if (stage.authority === "store")
        return { status: "store", code: stage.reason, movedItemCount: 0, planId: stage.planId };
      // The writer's own hold is why the move's condition is open.
      return waiting(writer.status === "held" ? writer.code : stage.reason);
    }
    const outcome = await applyKnowledgeHostMove(repositoryRoot, options);
    if (outcome.status === "failed") return waiting(outcome.code);
    const { planId, movedItemCount } = outcome.result;
    const verified = failedMoveChecks(outcome.result).length === 0;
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
      await nameTheStoreInInitialPolicy(repositoryRoot);
    return {
      status: "store",
      code: verified ? "store_authority" : "knowledge_store_verification_failed",
      movedItemCount,
      planId,
    };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return waiting(typeof code === "string" ? code : "knowledge_store_onboarding_failed");
  }
}

/** A cycle may read the policy at any moment (ADR-0987), so it never sees half of one. */
async function nameTheStoreInInitialPolicy(repositoryRoot: string): Promise<void> {
  const path = join(repositoryRoot, lervoRelativePaths.knowledgePolicy);
  if ((await readFile(path, "utf8")) !== initialKnowledgePolicyText) return;
  await writeAtomically(path, withPolicyKnowledgeAuthority(initialKnowledgePolicyText, "store"));
}
