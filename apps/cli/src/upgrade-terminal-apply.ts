// The terminal stages of `lervo upgrade --apply`: the provider hook files and launcher the planned
// terminal integration stage merges, then Lervo's own Git hooks (ADR-0687, delivery, "Lervo Git
// hooks"), which a held repository does not get. Each change is reported after the fact with its
// undo (ADR-0561).
import { effectBackupUndoCommand } from "./effect-backup.js";
import { settleTerminalIntegration } from "./terminal-integration-settlement.js";
import type { UpgradeReceipt } from "./upgrade-format.js";
import { unfinishedTerminalStepLines } from "./terminal-integration-unfinished.js";
import { installKnowledgeGitHooks } from "./upgrade-knowledge-git-hooks.js";
import type { RepositoryUpgradePlan } from "./upgrade-plan.js";
import { inspectTerminalIntegration } from "./upgrade-stage-inspection.js";
import type { UpgradeStageName } from "./upgrade-stage-policy.js";
import type { UpgradeStageClock } from "./upgrade-stage-timing.js";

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
    await confirmExclusion("terminal_integration");
    const settled = await settleTerminalIntegration({
      repositoryRoot: root,
      prepared: terminalNow.prepared,
      now: new Date(),
    });
    // A failed verification restored its backup; the independent stages still apply.
    if (settled.status !== "applied")
      skippedStages.push({ stage: "terminal_integration", reason: settled.status });
    else {
      const { backupId, changedPaths, unfinished } = settled;
      appliedStages.push("terminal_integration");
      // ADR-0708: Lervo commits nothing on its own; whoever ran the upgrade commits the change.
      const after = unfinishedTerminalStepLines(unfinished)
        .map((line) => ` ${line}`)
        .join("");
      const left = `left in the working tree for you to commit: ${changedPaths.join(", ")}`;
      if (backupId !== null)
        notices.push({
          stage: "terminal_integration",
          summary: `Merged the Lervo hooks into the provider hook files after backing them up; the result verified current and is ${left}.${after}`,
          undo: effectBackupUndoCommand(backupId, root),
        });
      else if (changedPaths.length > 0)
        notices.push({
          stage: "terminal_integration",
          summary: `Refreshed the tracked hook launcher; it is ${left}.${after}`,
          undo: "git restore -- .lervo/generated/terminal-hooks",
        });
    }
  }
  clock.lap("terminal_integration");

  // ADR-0687: Lervo's own Git hooks; a hook of the user's or a foreign `core.hooksPath` is left.
  if (!held) await installKnowledgeGitHooks(root, { appliedStages, skippedStages, notices });
}
