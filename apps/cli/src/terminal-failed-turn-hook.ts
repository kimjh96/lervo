// What a prompt's or a `Stop`'s hook records and answers once it failed.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { formatDegradedTerminalContext } from "./terminal-compact-format.js";
import { prepareTerminalBaseContext } from "./terminal-degraded-context.js";
import { TERMINAL_OBSERVATION_POLICY_VERSION } from "./terminal-event-coordinates.js";
import {
  everyReplyEndingInTime,
  type LoadedEveryReplyEnding,
} from "./terminal-every-reply-rules.js";
import { terminalHookFailureRecord } from "./terminal-failure-cause.js";
import type { ServedAnswer } from "./terminal-first-stop.js";
import { TERMINAL_HOOK_BUDGET_MS, withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { UnmanagedTerminalCoordinates } from "./terminal-hook-contract.js";
import { fallbackPromptAnswer, promptAnswer } from "./terminal-prompt-answer.js";
import { hookFailureNotRecorded } from "./terminal-rejected-ingress.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";
import { recordTerminalStageObservation } from "./terminal-stage-persistence.js";
import { stopAnswer } from "./terminal-stop-answer.js";
import { joinStopBlocks, reconcileStop } from "./terminal-stop-decision.js";
import type { TerminalWorkspaceBinding } from "./terminal-workspace-lifecycle.js";
import type { CliIo } from "./types.js";

/** What names one hook's stages in its records. */
export interface TerminalStageContext {
  /** The repository they are recorded in; undefined until it is found. */
  root: string | undefined;
  coordinates: UnmanagedTerminalCoordinates;
  observationId: string;
}

/** Records a prompt's or `Stop`'s failure, and answers what no answer was handed for yet. */
export async function answerFailedTurnHook(
  error: unknown,
  failed: {
    io: CliIo;
    provider: TerminalIntegrationProvider;
    input: { event: "UserPromptSubmit" | "Stop"; providerSessionId: string };
    startedAt: number;
    timing: TerminalStageObservationPort;
    stageContext: TerminalStageContext;
    served: ServedAnswer;
    repositoryRoot: string | undefined;
    checkoutRoot: string | undefined;
    workspaceBinding: TerminalWorkspaceBinding | null;
    /** The rules for every reply, read since the prompt arrived; the answer ends with them. */
    everyReply: Promise<LoadedEveryReplyEnding | null>;
  },
): Promise<number> {
  const { io, input, served, repositoryRoot } = failed;
  const failure = terminalHookFailureRecord(error);
  const deadline = failed.startedAt + TERMINAL_HOOK_BUDGET_MS;
  const everyReply = everyReplyEndingInTime(failed.everyReply);
  // A delivered prompt needs no fallback, so its base context is never prepared.
  const baseContext =
    !served.answered && input.event === "UserPromptSubmit" && repositoryRoot !== undefined
      ? prepareTerminalBaseContext(repositoryRoot, deadline, failed.checkoutRoot, everyReply)
      : Promise.resolve([]);
  const { root } = failed.stageContext;
  // Without the repository the failure is only said: a store opened where the hook ran would be a
  // linked worktree's own, which nothing reads.
  const recorded = async () => {
    if (root === undefined) throw error;
    await recordTerminalStageObservation({
      ...failed.stageContext,
      root,
      hookEvent: input.event,
      timing: failed.timing,
      outcome: "failed",
      ...failure,
      policyVersion: TERMINAL_OBSERVATION_POLICY_VERSION,
    });
  };
  await withinTerminalDeadline(deadline, "failure_record", recorded).catch((unrecorded: unknown) =>
    io.stderr(hookFailureNotRecorded(failure, unrecorded)),
  );
  // A delivered context stays delivered; a failure after it loses only its records. A
  // `Stop` answered at capture already handed the answer that waits for its judgment.
  if (served.answered) return 0;
  if (input.event === "UserPromptSubmit") {
    const lines = await baseContext;
    const degraded = formatDegradedTerminalContext(
      lines,
      failure.failureReason,
      failed.workspaceBinding,
    );
    io.stdout(promptAnswer(fallbackPromptAnswer(failed.provider, degraded, await everyReply)));
  } else {
    // ADR-0981: the check of the turn's changes finds its own repository, and one it cannot find
    // holds the turn once, so a `Stop` that failed before it still runs it.
    const reconciliation =
      served.reconciliation ?? reconcileStop(input, failed.provider, io, failed.startedAt, false);
    io.stdout(stopAnswer(joinStopBlocks(await reconciliation)));
  }
  return 0;
}
