import { readRepositoryHold } from "@lervo/repository-registry";

import { CommandFailure } from "./command-error-output.js";
import { holdEffect, releaseHeldEffects } from "./held-effect-debt.js";
import {
  applyTerminalIntegrationStage,
  type PreparedTerminalIntegration,
  type TerminalIntegrationApplication,
} from "./terminal-integration-stage.js";
import {
  TERMINAL_CHANGED_DURING_VERIFICATION,
  TERMINAL_VERIFICATION_FAILED,
} from "./terminal-integration-undo.js";
import { heldEffectNotReleased } from "./terminal-integration-unfinished.js";
import { terminalIntegrationHoldSubject } from "./upgrade-terminal-inspection.js";

export type TerminalIntegrationSettlement =
  | ({ status: "applied" } & Pick<
      TerminalIntegrationApplication,
      "backupId" | "changedPaths" | "unfinished"
    >)
  /** The owner holds the repository, so nothing was written. */
  | { status: "owner_hold" }
  /** The result did not verify: the backup is restored, and this exact plan is held as debt. */
  | { status: "verification_failed_restored" }
  /** Someone else changed the files during the check, so nothing is held and a retry can succeed. */
  | { status: "changed_during_verification"; detail: string };

/**
 * Applies a planned terminal integration and settles its held effect (ADR-0561): an apply that
 * verifies releases the hold, and one that does not is held, so no command loops on the same hook
 * bytes. `lervo upgrade --apply` and the start of a project both apply through here, so the owner's
 * hold on the repository is read here, right before the write. A record that cannot be released
 * after a verified write is named in the result; it does not hide the write.
 */
export async function settleTerminalIntegration(input: {
  repositoryRoot: string;
  prepared: PreparedTerminalIntegration;
  now: Date;
}): Promise<TerminalIntegrationSettlement> {
  const { repositoryRoot, prepared } = input;
  if ((await readRepositoryHold(repositoryRoot)) !== null) return { status: "owner_hold" };
  let application: TerminalIntegrationApplication;
  try {
    application = await applyTerminalIntegrationStage(input);
  } catch (error) {
    if (!(error instanceof CommandFailure)) throw error;
    if (error.code === TERMINAL_CHANGED_DURING_VERIFICATION)
      return { status: "changed_during_verification", detail: error.message };
    if (error.code !== TERMINAL_VERIFICATION_FAILED) throw error;
    await holdEffect({
      repositoryRoot,
      effect: "upgrade_terminal_integration",
      subject: terminalIntegrationHoldSubject(prepared.plan),
      reasonCode: "verification_failed",
    });
    return { status: "verification_failed_restored" };
  }
  const { backupId, changedPaths } = application;
  const unfinished = [...application.unfinished];
  await releaseHeldEffects(repositoryRoot, "upgrade_terminal_integration").catch(
    (error: unknown) => {
      unfinished.push(heldEffectNotReleased(error));
    },
  );
  return {
    status: "applied",
    backupId,
    changedPaths,
    unfinished,
  };
}
