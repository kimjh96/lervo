// What a checkout whose terminal hooks are not current is told: the command that changes the hook
// files, and who runs it. Only a foreground upgrade writes them; the host follower leaves them for
// one (ADR-0708), so no background worker ends this wait.
import type { KnowledgeLifecycleAttentionItemV1 } from "@lervo/application-contract";
import { messageText } from "@lervo/message-catalog";
import {
  KNOWLEDGE_MATERIALIZATION_RECOVERY_COMMAND,
  type TerminalIntegrationInspection,
} from "@lervo/repository-knowledge";
import { shellWord } from "@lervo/repository-registry";

import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";

const TERMINAL_INTEGRATION_STALE = "terminal_integration_stale";
const TERMINAL_INTEGRATION_BLOCKED = "terminal_integration_blocked";

/** The command that brings a checkout's terminal hooks up to date, from any folder. */
export function terminalHookRepairCommand(checkoutRoot: string): string {
  return `lervo upgrade --apply --root ${shellWord(checkoutRoot)}`;
}

/** The same for a checkout where a write was cut off: an upgrade refuses until that is settled. */
export function interruptedHookRepairCommand(checkoutRoot: string): string {
  const recover = `${KNOWLEDGE_MATERIALIZATION_RECOVERY_COMMAND} --root ${shellWord(checkoutRoot)}`;
  return `${recover} && ${terminalHookRepairCommand(checkoutRoot)}`;
}

/** The files an upgrade cannot write until someone repairs them; it rewrites Lervo's own runtime. */
function filesToRepair(terminal: TerminalIntegrationInspection): string[] {
  return terminal.blockers
    .filter((blocker) => blocker.code !== "runtime_invalid")
    .map((blocker) => `${blocker.path} (${blocker.code})`);
}

/** The lifecycle issue of a checkout's terminal hooks; none while they are current. */
export function terminalIntegrationIssues(
  terminal: TerminalIntegrationInspection,
  checkoutRoot: string,
): TerminalLifecycleInspection["issues"] {
  if (terminal.status === "current") return [];
  const command = terminalHookRepairCommand(checkoutRoot);
  const files = filesToRepair(terminal);
  return [
    files.length === 0
      ? {
          code: TERMINAL_INTEGRATION_STALE,
          command,
          detail: messageText("attention.terminalIntegration.stale"),
        }
      : {
          code: TERMINAL_INTEGRATION_BLOCKED,
          command,
          detail: messageText("attention.terminalIntegration.blocked", {
            files: files.join(", "),
          }),
        },
  ];
}

export function isTerminalIntegrationItem(item: KnowledgeLifecycleAttentionItemV1): boolean {
  return (
    item.issueCode === TERMINAL_INTEGRATION_STALE || item.issueCode === TERMINAL_INTEGRATION_BLOCKED
  );
}

/** The one step that ends the wait, for the agent working in the checkout. */
export function terminalIntegrationStep(item: KnowledgeLifecycleAttentionItemV1): {
  actor: string;
  waitingSince: string | null;
  recommendation: string;
} {
  // An item attributed before keeps its command there; its instruction then holds the sentence.
  const command = item.recordedInstruction ?? item.instruction;
  return {
    actor: "agent",
    waitingSince: null,
    recommendation: messageText(
      item.issueCode === TERMINAL_INTEGRATION_BLOCKED
        ? "attention.terminalIntegration.blockedNext"
        : "attention.terminalIntegration.staleNext",
      { command },
    ),
  };
}
