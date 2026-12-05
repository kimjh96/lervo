// The terminal stages of `lervo upgrade --apply`: the provider hook files and launcher the planned
// terminal integration stage merges, then Lervo's own Git hooks (ADR-0687, delivery, "Lervo Git
// hooks"), which a held repository does not get. Each change is reported after the fact with its
// undo (ADR-0561).
import { CommandFailure } from "./command-error-output.js";
import { effectBackupUndoCommand } from "./effect-backup.js";
import { holdEffect, releaseHeldEffects } from "./held-effect-debt.js";
import { applyTerminalIntegrationStage } from "./terminal-integration-stage.js";
import type { UpgradeReceipt } from "./upgrade-format.js";
import { installKnowledgeGitHooks } from "./upgrade-knowledge-git-hooks.js";
import type { RepositoryUpgradePlan } from "./upgrade-plan.js";
import { inspectTerminalIntegration } from "./upgrade-stage-inspection.js";
import type { UpgradeStageName } from "./upgrade-stage-policy.js";
import type { UpgradeStageClock } from "./upgrade-stage-timing.js";
import { terminalIntegrationHoldSubject } from "./upgrade-terminal-inspection.js";

export async function applyTerminalStages(
  approved: RepositoryUpgradePlan,
  run: {
    held: boolean;
    confirmExclusion: (nextStage: UpgradeStageName | null) => Promise<void>;
    clock: UpgradeStageClock;
    receipt: {
      appliedStages: string[];
      skippedStages: UpgradeReceipt["skippedStages"];
      notices: UpgradeReceipt["notices"];
    };
  },
): Promise<void> {
  const root = approved.repositoryRoot;
  const { held, confirmExclusion, clock } = run;
  const { appliedStages, skippedStages, notices } = run.receipt;
  const terminalNow =
    approved.stages.terminalIntegration.disposition === "safe_apply"
      ? await inspectTerminalIntegration(root)
      : null;
  if (
    terminalNow !== null &&
    terminalNow.stage.planId !== approved.stages.terminalIntegration.planId
  )
    throw new Error("The terminal integration plan changed before apply.");
  // A hold that started since planning holds the stage instead.
  if (terminalNow !== null && terminalNow.stage.disposition !== "safe_apply")
    skippedStages.push({ stage: "terminal_integration", reason: terminalNow.stage.reason });
  else if (terminalNow !== null) {
    const terminal = terminalNow;
    await confirmExclusion("terminal_integration");
    try {
      const { backupId, changedPaths } = await applyTerminalIntegrationStage({
        repositoryRoot: root,
        prepared: terminal.prepared,
        now: new Date(),
      });
      appliedStages.push("terminal_integration");
      await releaseHeldEffects(root, "upgrade_terminal_integration");
      // ADR-0708: Lervo commits nothing on its own; whoever ran the upgrade commits the change.
      const left = `left in the working tree for you to commit: ${changedPaths.join(", ")}`;
      if (backupId !== null)
        notices.push({
          stage: "terminal_integration",
          summary: `Merged the Lervo hooks into the provider hook files after backing them up; the result verified current and is ${left}.`,
          undo: effectBackupUndoCommand(backupId),
        });
      else if (changedPaths.length > 0)
        notices.push({
          stage: "terminal_integration",
          summary: `Refreshed the tracked hook launcher; it is ${left}.`,
          undo: "git restore -- .lervo/generated/terminal-hooks",
        });
    } catch (error) {
      if (!(
        error instanceof CommandFailure && error.code === "terminal_integration_verification_failed"
      ))
        throw error;
      // The backup is already restored; the independent stages still apply.
      await holdEffect({
        repositoryRoot: root,
        effect: "upgrade_terminal_integration",
        subject: terminalIntegrationHoldSubject(terminal.prepared.plan),
        reasonCode: "verification_failed",
      });
      skippedStages.push({ stage: "terminal_integration", reason: "verification_failed_restored" });
    }
  }
  clock.lap("terminal_integration");

  // ADR-0687: Lervo's own Git hooks; a hook of the user's or a foreign `core.hooksPath` is left.
  if (!held) await installKnowledgeGitHooks(root, { appliedStages, skippedStages, notices });
}
