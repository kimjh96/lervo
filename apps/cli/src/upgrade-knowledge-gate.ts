import {
  staleGitIndexLockInstruction,
  type KnowledgeEffectHold,
} from "@lervo/repository-knowledge-runtime";

import type { UpgradeStageBlocker } from "./upgrade-stage-inspection.js";

/** The debt reason an upgrade stage shows for a held effect: the exact cause, not its class. */
export function knowledgeEffectHoldReason(hold: KnowledgeEffectHold): string {
  return hold.reason === "commit_unavailable" ? hold.detail : hold.reason;
}

/**
 * The blockers a held effect adds to its stage: a stale Git index lock names its path, when it was
 * last modified, and the owner's exact removal step, because it never clears by itself and Lervo
 * never deletes it. The changing age stays out: the blocker is part of the plan body its ID
 * hashes, and a per-minute ID would defeat `upgrade_plan_unchanged` on every follower pass.
 */
export function knowledgeEffectHoldBlockers(hold: KnowledgeEffectHold): UpgradeStageBlocker[] {
  return hold.reason === "commit_unavailable" && hold.lock !== undefined
    ? [
        {
          code: "git_index_lock_stale",
          path: hold.lock.path,
          message: staleGitIndexLockInstruction(hold.lock, { withAge: false }),
        },
      ]
    : [];
}
