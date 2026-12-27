// How a failed terminal integration apply ends: what it wrote is put back from its backup, and what
// it did not write is left alone.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  newerSavesSentence,
  sha256,
  withNewerSaves,
  type TerminalIntegrationPlan,
} from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import {
  deleteReleasedBackups,
  effectBackupUndoCommand,
  releaseEffectBackup,
  type EffectBackup,
} from "./effect-backup.js";
import { undoFailedEffect } from "./effect-backup-undo.js";
import { terminalIntegrationUndoFailedText } from "./terminal-integration-failure-text.js";

/** The applied integration did not verify, and its files still held what the plan wrote. */
export const TERMINAL_VERIFICATION_FAILED = "terminal_integration_verification_failed";
/** The files no longer held what the plan wrote, so the check says nothing about the plan. */
export const TERMINAL_CHANGED_DURING_VERIFICATION =
  "terminal_integration_changed_during_verification";

interface FailedTerminalApply {
  repositoryRoot: string;
  plan: TerminalIntegrationPlan;
  /** Null when the plan changes only the generated launcher. */
  backup: EffectBackup | null;
  hookPaths: readonly string[];
}

/** Puts the hook files back and answers the paths left alone; a failure names both causes. */
async function undoTerminalWrites(failed: FailedTerminalApply, error: unknown): Promise<string[]> {
  const { repositoryRoot, plan, backup } = failed;
  if (backup === null) return [];
  return undoFailedEffect(repositoryRoot, backup).catch((undoError: unknown) => {
    throw new CommandFailure(
      "terminal_integration_undo_failed",
      terminalIntegrationUndoFailedText({
        error,
        undoError,
        hookPaths: failed.hookPaths,
        undo: effectBackupUndoCommand(backup.backupId, repositoryRoot),
      }),
      { planId: plan.planId, backupId: backup.backupId },
      { cause: new AggregateError([error, undoError]) },
    );
  });
}

/**
 * Ends an apply that threw. Only writes still in place are undone (ADR-0561): an apply refused
 * because another start came first wrote nothing, and undoing the bytes both of them planned would
 * take out the other's hooks. Its backup covers no write, so it is not kept.
 */
export async function failTerminalApply(
  failed: FailedTerminalApply & { error: unknown; writesKept: boolean },
): Promise<never> {
  const { repositoryRoot, backup, error } = failed;
  if (failed.writesKept) throw withNewerSaves(error, await undoTerminalWrites(failed, error));
  // A released folder that cannot be deleted now is tried again by the next effect.
  if (backup !== null && (await releaseEffectBackup(repositoryRoot, backup.backupId)))
    await deleteReleasedBackups(repositoryRoot);
  throw error;
}

/** Whether every file still holds exactly what the plan wrote. */
async function holdsPlannedBytes(plan: TerminalIntegrationPlan): Promise<boolean> {
  for (const operation of plan.operations) {
    const bytes = await readFile(resolve(plan.repositoryRoot, operation.path)).catch(() => null);
    // A planned removal wants no file there.
    const wanted = "desiredHash" in operation ? operation.desiredHash : null;
    if ((bytes === null ? null : sha256(bytes)) !== wanted) return false;
  }
  return true;
}

/**
 * Ends an apply whose result did not verify. The code says whether the check judged the plan's own
 * bytes: only then would the same plan fail again.
 */
export async function failTerminalVerification(
  failed: FailedTerminalApply & { problem: string },
): Promise<never> {
  const { plan, backup, problem } = failed;
  // Read before the undo, which puts the earlier bytes back.
  const judged = await holdsPlannedBytes(plan);
  const unverified = judged
    ? `The applied terminal integration did not verify: ${problem}.`
    : `The hook files changed while Lervo checked them, so the check says nothing about the change it made: ${problem}.`;
  const newer = await undoTerminalWrites(failed, unverified);
  throw new CommandFailure(
    judged ? TERMINAL_VERIFICATION_FAILED : TERMINAL_CHANGED_DURING_VERIFICATION,
    `${unverified} ${
      backup === null
        ? "No provider hook file was changed."
        : `The provider hook files were restored from their backup.${newerSavesSentence(newer)}`
    }`,
    { planId: plan.planId },
  );
}
