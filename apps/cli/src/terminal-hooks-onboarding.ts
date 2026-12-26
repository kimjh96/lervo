import { errorCode } from "./command-error-output.js";
import { effectBackupUndoCommand } from "./effect-backup.js";
import { terminalActivation } from "./terminal-integration-format.js";
import { settleTerminalIntegration } from "./terminal-integration-settlement.js";
import { inspectTerminalIntegration } from "./upgrade-terminal-inspection.js";

/** What the start of a project did with the provider hooks that carry Lervo's rules. */
export type TerminalHooksOnboarding =
  | { status: "current" }
  | {
      status: "installed";
      /** Files Lervo wrote or merged into; they stay uncommitted (ADR-0708). */
      changedPaths: string[];
      /** Puts the provider hook files back, or null when only the launcher changed. */
      undo: string | null;
      /** The one review Codex asks of the person before it runs project hooks. */
      activation: typeof terminalActivation;
    }
  | {
      status: "not_installed";
      /** The stage's own reason, or the code of the failure that stopped it. */
      code: string;
      detail: string | null;
      blockers: Array<{ code: string; path: string }>;
    };

/**
 * Installs the provider hooks when a project starts with Lervo. The stage depends on no knowledge
 * stage, as in `lervo upgrade`, so a knowledge plan nobody can cross-check yet never keeps the
 * owner's rules from the project's first session. A provider file of the user's is backed up,
 * merged, and verified (ADR-0561); one Lervo cannot merge is left as it is and named. A failure
 * is reported as the reason and does not undo the start: `lervo upgrade --apply` tries again.
 */
export async function onboardTerminalHooks(
  repositoryRoot: string,
  now: Date,
): Promise<TerminalHooksOnboarding> {
  try {
    const { stage, prepared } = await inspectTerminalIntegration(repositoryRoot);
    if (stage.disposition === "current") return { status: "current" };
    if (stage.disposition !== "safe_apply")
      return {
        status: "not_installed",
        code: stage.reason,
        detail: null,
        blockers: prepared.plan.blockers.map(({ code, path }) => ({ code, path })),
      };
    const settled = await settleTerminalIntegration({ repositoryRoot, prepared, now });
    if (settled.status !== "applied")
      return { status: "not_installed", code: settled.status, detail: null, blockers: [] };
    return {
      status: "installed",
      changedPaths: settled.changedPaths,
      undo: settled.backupId === null ? null : effectBackupUndoCommand(settled.backupId),
      activation: terminalActivation,
    };
  } catch (error) {
    return {
      status: "not_installed",
      code: errorCode(error),
      detail: error instanceof Error ? error.message : String(error),
      blockers: [],
    };
  }
}
