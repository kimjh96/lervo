import type { TerminalIntegrationPlan } from "@lervo/repository-knowledge";

import { effectBackupUndoCommand } from "./effect-backup.js";
import type { TerminalIntegrationApplication } from "./terminal-integration-stage.js";
import { unfinishedTerminalStepLines } from "./terminal-integration-unfinished.js";

export const terminalActivation = {
  status: "action_required" as const,
  requiredOnce: {
    provider: "codex" as const,
    instruction:
      "Open Codex in this repository, run /hooks, then review and trust the Lervo UserPromptSubmit and Stop command hooks. Codex skips untrusted project hooks.",
  },
  verification:
    "Run lervo terminal status after one prompt and one completed turn in each installed provider.",
};

/** Handlers that run Lervo's retired `--observe` but are not the line Lervo wrote. */
const leftLine = (left: readonly string[] | undefined) =>
  left === undefined
    ? ""
    : `\n    left: a handler with --observe at ${left.join(", ")} is not exactly the one Lervo wrote; remove it yourself if you no longer need it.`;

export function formatTerminalIntegrationPlan(terminal: TerminalIntegrationPlan): string {
  if (terminal.status === "blocked")
    return `Terminal integration migration is blocked.\n${terminal.blockers.map((item) => `  ${item.provider} [${item.code}] ${item.path}`).join("\n")}\nExisting provider settings and hooks were not changed.\n`;
  return `Terminal integration plan created.\nplan: ${terminal.planId}\ncontract: ${terminal.contractId}\nruntime: ${terminal.runtime.action} ${terminal.runtime.path}\ntargets:\n${terminal.targets.map((item) => `  ${item.provider}: ${item.action} ${item.path} · ${item.beforeHash ?? "absent"} → ${item.afterHash ?? "blocked"}${leftLine(item.left)}`).join("\n")}${terminal.approvalHash === null ? "\nOnly the generated runtime changes." : "\nApply backs up the provider hook files, verifies the result, and restores the backup on failure."}\nExisting provider settings and hooks have not been changed. Apply it with lervo migrate knowledge --apply ${terminal.planId}.\n`;
}

/** What an applied terminal integration reports, its undo included, as text or JSON. */
export function terminalIntegrationAppliedOutput(
  applied: Pick<TerminalIntegrationApplication, "receipt" | "backupId" | "unfinished">,
  repositoryRoot: string,
  json: boolean,
): string {
  const { receipt, backupId, unfinished } = applied;
  if (json)
    return `${JSON.stringify({ ...receipt, backupId, unfinished, activation: terminalActivation }, null, 2)}\n`;
  return `${[
    "Applied the Codex and Claude terminal integration without replacing existing provider hooks.",
    `plan: ${receipt.planId}`,
    `contract: ${receipt.contractId}`,
    ...(backupId === null ? [] : [`Undo: ${effectBackupUndoCommand(backupId, repositoryRoot)}`]),
    ...unfinishedTerminalStepLines(unfinished),
    `ACTION REQUIRED ONCE FOR CODEX: ${terminalActivation.requiredOnce.instruction}`,
    `VERIFY: ${terminalActivation.verification}`,
  ].join("\n")}\n`;
}
