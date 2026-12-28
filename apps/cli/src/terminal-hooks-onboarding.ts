import {
  inspectKnowledgeMaterializationOwner,
  KNOWLEDGE_MATERIALIZATION_RECOVERY_COMMAND,
} from "@lervo/repository-knowledge";
import { repositoryReleaseCommand, shellWord } from "@lervo/repository-registry";

import { errorCode } from "./command-error-output.js";
import { effectBackupUndoCommand } from "./effect-backup.js";
import { isOwnerHold } from "./held-effect-debt.js";
import { settleInterruptedMaterialization } from "./knowledge-materialization-recovery.js";
import { terminalActivation } from "./terminal-integration-format.js";
import { settleTerminalIntegration } from "./terminal-integration-settlement.js";
import type { UnfinishedTerminalStep } from "./terminal-integration-unfinished.js";
import { inspectTerminalIntegration } from "./upgrade-terminal-inspection.js";

/** What the start of a project did with the provider hooks that carry Lervo's rules. */
export type TerminalHooksOnboarding =
  | { status: "current" }
  | {
      status: "installed";
      /** Files Lervo wrote or merged into; it commits them only in a new project's first commit. */
      changedPaths: string[];
      /** Those of `changedPaths` that a new project's first commit holds. */
      committedPaths: string[];
      /** Puts the provider hook files back, or null when only the launcher changed. */
      undo: string | null;
      /** The backup `undo` restores, or null with it. */
      backupId: string | null;
      /** The one review Codex asks of the person before it runs project hooks. */
      activation: typeof terminalActivation;
      /** Steps after the write that failed; the hooks are in place. */
      unfinished: UnfinishedTerminalStep[];
    }
  | {
      status: "not_installed";
      /** The stage's own reason, or the code of the failure that stopped it. */
      code: string;
      detail: string | null;
      blockers: Array<{ code: string; path: string }>;
      /** Ends the owner's hold that keeps the hooks out, or null when the owner holds nothing. */
      ownerRelease: string | null;
      /** Shows the stage and what holds it, and changes nothing. */
      upgrade: string;
      /**
       * Tries the stage again, and first ends the owner's hold when one keeps the hooks out and
       * settles an interrupted write, which `lervo upgrade` refuses to work over. Null when the same
       * change would fail again: a failed verification holds that exact plan.
       */
      retry: string | null;
    };

type NotInstalled = Extract<TerminalHooksOnboarding, { status: "not_installed" }>;

/** The reasons of a plan held for its failed verification: now, or in an earlier start. */
const HELD_UNTIL_THE_PLAN_CHANGES: ReadonlySet<string> = new Set([
  "verification_failed",
  "verification_failed_restored",
]);

/**
 * Installs the provider hooks when a project starts with Lervo. The stage depends on no knowledge
 * stage, as in `lervo upgrade`, so a knowledge plan nobody can cross-check yet never keeps the
 * owner's rules from the project's first session. A provider file of the user's is backed up,
 * merged, and verified (ADR-0561); one Lervo cannot merge is left as it is and named. A write that
 * a stopped start left half done is settled first, so the plan reads whole files. A failure
 * is reported as the reason and does not undo the start; `retry` tries again when that can succeed.
 */
export async function onboardTerminalHooks(
  repositoryRoot: string,
  now: Date,
): Promise<TerminalHooksOnboarding> {
  const upgrade = `lervo upgrade --root ${shellWord(repositoryRoot)}`;
  const notInstalled = async (
    code: string,
    found: Partial<Pick<NotInstalled, "detail" | "blockers">> = {},
  ): Promise<NotInstalled> => {
    const ownerRelease = isOwnerHold(code) ? repositoryReleaseCommand(repositoryRoot) : null;
    // A marker that cannot be read has already given the failure its code.
    const owner = await inspectKnowledgeMaterializationOwner({ repositoryRoot }).catch(() => null);
    const recover = `${KNOWLEDGE_MATERIALIZATION_RECOVERY_COMMAND} --root ${shellWord(repositoryRoot)}`;
    const steps = [
      ...(ownerRelease === null ? [] : [ownerRelease]),
      ...(owner === "interrupted" ? [recover] : []),
      `${upgrade} --apply`,
    ];
    return {
      status: "not_installed",
      code,
      detail: found.detail ?? null,
      blockers: found.blockers ?? [],
      ownerRelease,
      upgrade,
      retry: HELD_UNTIL_THE_PLAN_CHANGES.has(code) ? null : steps.join(" && "),
    };
  };
  try {
    await settleInterruptedMaterialization(repositoryRoot, now);
    const { stage, prepared } = await inspectTerminalIntegration(repositoryRoot);
    if (stage.disposition === "current") return { status: "current" };
    if (stage.disposition !== "safe_apply")
      return await notInstalled(stage.reason, {
        blockers: prepared.plan.blockers.map(({ code, path }) => ({ code, path })),
      });
    const settled = await settleTerminalIntegration({ repositoryRoot, prepared, now });
    if (settled.status === "changed_during_verification")
      return await notInstalled(settled.status, { detail: settled.detail });
    if (settled.status !== "applied") return await notInstalled(settled.status);
    return {
      status: "installed",
      changedPaths: settled.changedPaths,
      committedPaths: [],
      undo:
        settled.backupId === null
          ? null
          : effectBackupUndoCommand(settled.backupId, repositoryRoot),
      backupId: settled.backupId,
      activation: terminalActivation,
      unfinished: settled.unfinished,
    };
  } catch (error) {
    return notInstalled(errorCode(error), {
      detail: error instanceof Error ? error.message : String(error),
    });
  }
}
