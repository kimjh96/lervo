// A hook whose input was rejected (ADR-0635) still leaves a failed stage observation, so its
// failure is visible, but nothing in its input can be trusted to attribute it.
import { codedFailureMessage } from "./terminal-coded-message.js";
import type { TerminalHookFailureRecord } from "./terminal-failure-cause.js";
import {
  newTerminalIdentifier,
  TERMINAL_OBSERVATION_POLICY_VERSION,
} from "./terminal-event-coordinates.js";
import { TERMINAL_HOOK_BUDGET_MS, withinTerminalDeadline } from "./terminal-hook-budget.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";
import { recordTerminalStageObservation } from "./terminal-stage-persistence.js";

/** A failed hook whose failure could not be recorded either: only its error output can say it. */
export function hookFailureNotRecorded(
  { failureReason }: TerminalHookFailureRecord,
  error: unknown,
): string {
  return codedFailureMessage(
    "hook_failure_not_recorded",
    [failureReason],
    "Lervo could not record that this hook failed, so its records may miss the failure",
    error,
  );
}

/**
 * Records a hook whose input was rejected. It has no trustworthy provider session or hook event,
 * so the record stays unattributed.
 */
export async function recordRejectedIngress(
  cwd: string,
  timing: TerminalStageObservationPort,
  failure: TerminalHookFailureRecord,
  startedAt: number,
  stderr: (message: string) => void,
): Promise<void> {
  const observationId = newTerminalIdentifier("tobs");
  await withinTerminalDeadline(startedAt + TERMINAL_HOOK_BUDGET_MS, "failure_record", async () => {
    const root = (await resolveTerminalRoots(cwd)).evidenceRoot;
    await recordTerminalStageObservation({
      root,
      coordinates: {
        runId: `run_unattributed_${observationId.slice(5)}`,
        sessionId: `ses_unattributed_${observationId.slice(5)}`,
      },
      observationId,
      timing,
      outcome: "failed",
      ...failure,
      policyVersion: TERMINAL_OBSERVATION_POLICY_VERSION,
    });
  }).catch((error: unknown) => stderr(hookFailureNotRecorded(failure, error)));
}
