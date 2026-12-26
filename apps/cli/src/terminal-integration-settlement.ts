import { CommandFailure } from "./command-error-output.js";
import { holdEffect, releaseHeldEffects } from "./held-effect-debt.js";
import {
  applyTerminalIntegrationStage,
  type PreparedTerminalIntegration,
  type TerminalIntegrationApplication,
} from "./terminal-integration-stage.js";
import { terminalIntegrationHoldSubject } from "./upgrade-terminal-inspection.js";

export type TerminalIntegrationSettlement =
  | ({ status: "applied" } & Pick<TerminalIntegrationApplication, "backupId" | "changedPaths">)
  /** The result did not verify: the backup is restored, and this exact plan is held as debt. */
  | { status: "verification_failed_restored" };

/**
 * Applies a planned terminal integration and settles its held effect (ADR-0561): an apply that
 * verifies releases the hold, and one that does not is held, so no command loops on the same hook
 * bytes. `lervo upgrade --apply` and the start of a project both apply through here.
 */
export async function settleTerminalIntegration(input: {
  repositoryRoot: string;
  prepared: PreparedTerminalIntegration;
  now: Date;
}): Promise<TerminalIntegrationSettlement> {
  const { repositoryRoot, prepared } = input;
  let application: TerminalIntegrationApplication;
  try {
    application = await applyTerminalIntegrationStage(input);
  } catch (error) {
    if (!(
      error instanceof CommandFailure && error.code === "terminal_integration_verification_failed"
    ))
      throw error;
    await holdEffect({
      repositoryRoot,
      effect: "upgrade_terminal_integration",
      subject: terminalIntegrationHoldSubject(prepared.plan),
      reasonCode: "verification_failed",
    });
    return { status: "verification_failed_restored" };
  }
  await releaseHeldEffects(repositoryRoot, "upgrade_terminal_integration");
  return {
    status: "applied",
    backupId: application.backupId,
    changedPaths: application.changedPaths,
  };
}
