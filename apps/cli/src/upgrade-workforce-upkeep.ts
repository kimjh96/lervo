// The workforce stage's upkeep after its migration, run while the repository is not held: each
// agent's origin recorded once (ADR-0643), the sweep of conversations whose worktree vanished
// without a retire (Lervo ADE coordination, "Lease lifetime"), and the state writes a crash stopped
// halfway (ADR-1002).
import { AgentWorkforceError, removeAbandonedWorkforceWrites } from "@lervo/agent-workforce";
import { ProjectStorageError } from "@lervo/project-storage";

import { recordPendingAgentOrigins } from "./agent-origin-stage.js";
import { sweepGoneConversationWorktrees } from "./conversation-worktree-sweep.js";
import type { UpgradeReceipt } from "./upgrade-format.js";

const ABANDONED_WRITES_STAGE = "abandoned_workforce_writes";
const ABANDONED_WRITES_FAILED = "abandoned_workforce_writes_failed";

type UpkeepReceipt = Pick<UpgradeReceipt, "appliedStages" | "skippedStages">;

/** Removes them, or says why not; a failure never fails the upgrade, and the next one tries again. */
async function sweepAbandonedWrites(root: string, receipt: UpkeepReceipt): Promise<void> {
  try {
    if ((await removeAbandonedWorkforceWrites(root)) > 0)
      receipt.appliedStages.push(ABANDONED_WRITES_STAGE);
  } catch (error) {
    receipt.skippedStages.push({
      stage: ABANDONED_WRITES_STAGE,
      reason:
        error instanceof AgentWorkforceError || error instanceof ProjectStorageError
          ? error.code
          : ABANDONED_WRITES_FAILED,
    });
  }
}

export async function applyWorkforceUpkeep(root: string, receipt: UpkeepReceipt): Promise<void> {
  if ((await recordPendingAgentOrigins(root)) > 0) receipt.appliedStages.push("workforce_origins");
  const sweep = await sweepGoneConversationWorktrees(root);
  if (sweep.retiredConversationCount > 0) receipt.appliedStages.push("conversation_worktree_sweep");
  if (sweep.failure !== undefined)
    receipt.skippedStages.push({ stage: "conversation_worktree_sweep", reason: sweep.failure });
  await sweepAbandonedWrites(root, receipt);
}
