// The `lervo upgrade` step that keeps Lervo's Git hooks current (ADR-0687, delivery, "Lervo Git
// hooks"). The hooks directory is not repository content and is shared by every worktree of the
// repository, so one install covers them all. Each install is reported after the fact with its undo.
import { applyKnowledgeGitHooks, inspectKnowledgeGitHooks } from "./knowledge-git-hooks.js";
import type { UpgradeReceipt } from "./upgrade-format.js";

export async function installKnowledgeGitHooks(
  root: string,
  receipt: {
    appliedStages: string[];
    skippedStages: UpgradeReceipt["skippedStages"];
    notices: UpgradeReceipt["notices"];
  },
): Promise<void> {
  try {
    const written = await applyKnowledgeGitHooks(await inspectKnowledgeGitHooks(root));
    if (written.length === 0) return;
    receipt.appliedStages.push("knowledge_git_hooks");
    receipt.notices.push({
      stage: "terminal_integration",
      summary: `Installed Lervo's Git hooks, which hold an agent session's commit or push until it acknowledges changed owner rules and let every other one run: ${written.join(", ")}.`,
      undo: `rm ${written.map((path) => JSON.stringify(path)).join(" ")}`,
    });
  } catch {
    receipt.skippedStages.push({ stage: "knowledge_git_hooks", reason: "install_failed" });
  }
}
