import { formatDegradedTerminalContext } from "./terminal-compact-format.js";
import { withTerminalSnapshotDeadline } from "./terminal-repository-snapshot.js";
import { parseArgs } from "node:util";

import { HOOK_NO_ANSWER } from "@lervo/adapter-contract";
import { BATCH_HOOK_VARIABLE, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import {
  newTerminalIdentifier,
  TERMINAL_HOOK_BUILD_DIGEST,
  TERMINAL_OBSERVATION_POLICY_VERSION,
  unmanagedTerminalCoordinates,
} from "./terminal-event-coordinates.js";
import type { UnmanagedTerminalCoordinates } from "./terminal-hook-contract.js";
import { parseTerminalHookIngress } from "./terminal-hook-input.js";
import { TerminalHookInputError } from "./terminal-hook-input-problem.js";
import { terminalHookFailureRecord } from "./terminal-failure-cause.js";
import { prepareAndRecordTerminalPrompt } from "./terminal-prompt-hook.js";
import { answerReenteredStop } from "./terminal-stop-decision.js";
import { answerFirstStop, type ServedAnswer } from "./terminal-first-stop.js";
import {
  budgetTerminalStages,
  TERMINAL_HOOK_BUDGET_MS,
  withinTerminalDeadline,
} from "./terminal-hook-budget.js";
import { prepareTerminalBaseContext } from "./terminal-degraded-context.js";
import {
  endedWithEveryReplyRules,
  everyReplyEndingFor,
  everyReplyEndingInTime,
  type LoadedEveryReplyEnding,
} from "./terminal-every-reply-rules.js";
import { recordRejectedIngress } from "./terminal-rejected-ingress.js";
import { recordTerminalStageObservation } from "./terminal-stage-persistence.js";
import {
  attachTerminalWorkspace,
  TerminalWorkspaceIsolationError,
  type TerminalWorkspaceBinding,
} from "./terminal-workspace-lifecycle.js";
import { takeSessionCheckpoint } from "./terminal-checkpoint-hook.js";
import { answerWithoutTurn, isTurnlessInput } from "./terminal-turnless-hook.js";
import type { CliIo, CliServices } from "./types.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { unverifiedClaimAnswer } from "./write-claims.js";
import { type RunningHandler, worktreeAnswersInstead } from "./session-running-handlers.js";
import { rulePartOf } from "./terminal-rule-part-hook.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import { writtenTextAtStop } from "./written-text-stop.js";

/**
 * What a hook that failed before answering prints: an empty answer, or for a claim handler, the
 * refusal of the write as unverified, never letting it through unchecked (ADR-0652). A knowledge
 * handler fails open (ADR-0687): the call runs without the rules.
 */
function failedHookAnswer(args: readonly string[], failureReason: string): string {
  const at = args.indexOf("--provider");
  const provider = at === -1 ? undefined : args[at + 1];
  return args.includes("--claim") && provider !== undefined
    ? unverifiedClaimAnswer(provider, failureReason)
    : HOOK_NO_ANSWER;
}

/** The hook's provider, contract, and parsed input, or an ingress failure. */
async function parseTerminalHookArguments(
  args: string[],
  io: CliIo,
  environment: NodeJS.ProcessEnv = process.env,
) {
  const parsed = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: {
      provider: { type: "string" },
      contract: { type: "string" },
      claim: { type: "boolean" },
      knowledge: { type: "boolean" },
      "every-reply": { type: "boolean" },
      observe: { type: "boolean" },
      "rule-part": { type: "string" },
    },
  });
  if (parsed.values.provider !== "codex" && parsed.values.provider !== "claude")
    throw new TerminalHookInputError("hook_provider_unsupported");
  const provider: TerminalIntegrationProvider = parsed.values.provider;
  if (parsed.values.contract !== "1" && parsed.values.contract !== "2")
    throw new TerminalHookInputError("hook_contract_unsupported");
  if (io.stdin === undefined) throw new TerminalHookInputError("hook_input_unavailable");
  const input = parseTerminalHookIngress(await io.stdin());
  // Only the claim and knowledge handlers answer a tool call, so the launcher can defer a claim
  // unread; each handler is its own provider hook entry. The retired observation handler
  // (ADR-0700) is still accepted, at both ends of a call, and answers nothing.
  const flags = (["claim", "knowledge", "every-reply", "observe"] as const).filter(
    (flag) => parsed.values[flag] === true,
  );
  if (flags.length > 1) throw new TerminalHookInputError("hook_handler_conflict");
  const handler = flags[0] ?? null;
  const toolCall = ["PreToolUse", "PostToolUse", "PostToolBatch"].includes(input.event);
  if ((handler !== null) !== toolCall) throw new TerminalHookInputError("hook_handler_mismatch");
  if (input.event === "PostToolUse" && handler !== "observe")
    throw new TerminalHookInputError("hook_observation_handler_required");
  if (input.event === "PostToolBatch" && handler !== "every-reply")
    throw new TerminalHookInputError("hook_every_reply_handler_required");
  if (input.event === "PreToolUse" && environment[BATCH_HOOK_VARIABLE] === "1")
    input.batchHookRegistered = true;
  return {
    rulePart: rulePartOf(parsed.values["rule-part"], input.event),
    handler,
    provider,
    contractId:
      parsed.values.contract === "2"
        ? ("lervo_terminal_hooks_v2" as const)
        : ("lervo_terminal_hooks_v1" as const),
    input,
  };
}

/** Which of Lervo's handlers the provider runs, and for what. */
const runningHandler = ({
  input,
  handler,
  rulePart,
}: Awaited<ReturnType<typeof parseTerminalHookArguments>>): RunningHandler => ({
  event: input.event,
  ...(input.event === "SessionStart" ? { source: input.source } : {}),
  handler,
  rulePart,
});

const promptAnswer = (additionalContext: string) =>
  `${JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext } })}\n`;

/**
 * The hook's services. `openTurnJudgmentAsk` is the provider call of a turn's judgment (ADR-0738)
 * and of a served tool call's line check (ADR-0854); the provider hook entries pass it, and a
 * caller without it, such as a test of other stages, judges no turn and checks no line.
 */
export type TerminalHookServices = Pick<CliServices, "createTerminalStageObservation"> & {
  openTurnJudgmentAsk?: OpenTurnJudgmentAsk;
};

export function runTerminalHookCommand(
  args: string[],
  io: CliIo,
  services: TerminalHookServices,
  /**
   * When the hook started. The context server passes the client's start, so the budget and the
   * recorded total include the time the launcher spent before the request arrived.
   */
  startedAt = performance.now(),
): Promise<number> {
  return withTerminalSnapshotDeadline(startedAt + TERMINAL_HOOK_BUDGET_MS / 2, () =>
    executeTerminalHookCommand(args, io, services, startedAt),
  );
}

/** Records the prompt's stages and blocks it: its workspace attach broke assignment isolation. */
async function refuseIsolatedWorkspace(
  error: TerminalWorkspaceIsolationError,
  io: CliIo,
  observation: Parameters<typeof recordTerminalStageObservation>[0],
): Promise<number> {
  await recordTerminalStageObservation(observation);
  io.stdout(
    `${JSON.stringify({
      decision: "block",
      reason: `Lervo blocked terminal workspace attachment.\n${error.code}: run lervo workspace inspect --json and recover only this assignment workspace.`,
    })}\n`,
  );
  return 0;
}

/** What names one hook's stages in its records. */
interface TerminalStageContext {
  root: string;
  coordinates: UnmanagedTerminalCoordinates;
  observationId: string;
}

/** Records a prompt's or `Stop`'s failure, and answers what no answer was handed for yet. */
async function answerFailedTurnHook(
  error: unknown,
  failed: {
    io: CliIo;
    input: { event: "UserPromptSubmit" | "Stop" };
    startedAt: number;
    timing: ReturnType<typeof budgetTerminalStages>;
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
  await withinTerminalDeadline(deadline, "failure_record", () =>
    recordTerminalStageObservation({
      ...failed.stageContext,
      hookEvent: input.event,
      timing: failed.timing,
      outcome: "failed",
      ...failure,
      policyVersion: TERMINAL_OBSERVATION_POLICY_VERSION,
    }),
  ).catch(() => undefined);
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
    io.stdout(promptAnswer(endedWithEveryReplyRules(degraded, await everyReply)));
  } else io.stdout(HOOK_NO_ANSWER);
  return 0;
}

/** ADR-0636: a served prompt is answered once its context is prepared, and recorded after. */
async function answerPreparedPrompt(
  io: CliIo,
  served: ServedAnswer,
  prompt: Omit<Parameters<typeof prepareAndRecordTerminalPrompt>[0], "deliver">,
): Promise<void> {
  const answer = io.answer;
  const additionalContext = await prepareAndRecordTerminalPrompt({
    ...prompt,
    ...(answer === undefined
      ? {}
      : {
          deliver: (prepared: string) => {
            served.answered = true;
            answer(promptAnswer(prepared));
          },
        }),
  });
  if (!served.answered) io.stdout(promptAnswer(additionalContext));
}

async function executeTerminalHookCommand(
  args: string[],
  io: CliIo,
  services: TerminalHookServices,
  startedAt: number,
): Promise<number> {
  const observation = services.createTerminalStageObservation(TERMINAL_HOOK_BUILD_DIGEST);
  const timing = budgetTerminalStages(observation, startedAt);
  try {
    const ingress = await timing.measure("ingress_integrity", () =>
      parseTerminalHookArguments(args, io),
    );
    const { provider, contractId, input } = ingress;
    if (await worktreeAnswersInstead(provider, runningHandler(ingress))) {
      io.stdout(HOOK_NO_ANSWER);
      return 0;
    }
    if (isTurnlessInput(input))
      return answerWithoutTurn({ ...ingress, input }, io, observation, startedAt, services);
    // ADR-0726 decision 0: every Stop leaves where the session stands, held turn or not.
    if (input.event === "Stop")
      await timing.observe("session_checkpoint", () =>
        takeSessionCheckpoint(io, provider, input, "stop", startedAt),
      );
    // ADR-0968: after either `Stop`'s answer, whatever became of the turn's records.
    const writtenText = () =>
      writtenTextAtStop(
        io,
        provider,
        input.providerSessionId,
        services.openTurnJudgmentAsk,
        !input.stopHookActive,
      );
    if (input.event === "Stop" && input.stopHookActive)
      return await answerReenteredStop(
        input,
        provider,
        io,
        startedAt,
        services.openTurnJudgmentAsk,
      ).finally(writtenText);
    const coordinates = unmanagedTerminalCoordinates(provider, input);
    const stageContext: TerminalStageContext = {
      root: io.cwd,
      coordinates,
      observationId: newTerminalIdentifier("tobs"),
    };
    let repositoryRoot: string | undefined;
    let checkoutRoot: string | undefined;
    const served: ServedAnswer = { answered: false };
    let workspaceBinding: TerminalWorkspaceBinding | null = null;
    let everyReply: Promise<LoadedEveryReplyEnding | null> = Promise.resolve(null);
    try {
      // A linked worktree runs in its own files and records into its registered repository.
      const { evidenceRoot: root, executionRoot } = await timing.measure(
        "repository_discovery",
        () => resolveTerminalRoots(io.cwd),
      );
      stageContext.root = root;
      repositoryRoot = root;
      checkoutRoot = executionRoot;
      const occurredAt = new Date().toISOString();
      if (input.event === "UserPromptSubmit") {
        const observationId = stageContext.observationId;
        // Read before any step that can fail or take the budget, so whatever answers this prompt
        // ends with these rules (ADR-0728).
        everyReply = everyReplyEndingFor({
          evidenceRoot: root,
          executionRoot,
          hook: "prompt",
          form: "full",
          now: new Date(occurredAt),
          deadline: startedAt + TERMINAL_HOOK_BUDGET_MS,
        });
        try {
          workspaceBinding = await timing.measure("lifecycle_inspection", () =>
            attachTerminalWorkspace({
              root: executionRoot,
              provider,
              providerSessionId: input.providerSessionId,
              now: new Date(occurredAt),
            }),
          );
        } catch (error) {
          if (!(error instanceof TerminalWorkspaceIsolationError)) throw error;
          return refuseIsolatedWorkspace(error, io, {
            root,
            coordinates,
            observationId,
            hookEvent: input.event,
            timing,
            outcome: "completed",
            policyVersion: TERMINAL_OBSERVATION_POLICY_VERSION,
          });
        }
        await answerPreparedPrompt(io, served, {
          root,
          executionRoot,
          prompt: input.prompt!,
          providerSessionId: input.providerSessionId,
          transcriptPath: input.transcriptPath,
          provider,
          observationId,
          workspaceBinding,
          timing,
          coordinates,
          contractId,
          occurredAt,
          deadlineMs: startedAt + TERMINAL_HOOK_BUDGET_MS,
          everyReply,
          environment: process.env,
        });
        return 0;
      }
      return await answerFirstStop({
        io,
        services,
        timing,
        input,
        provider,
        contractId,
        root,
        executionRoot,
        coordinates,
        occurredAt,
        startedAt,
        stageContext,
        served,
      }).finally(writtenText);
    } catch (error) {
      return await answerFailedTurnHook(error, {
        io,
        input,
        startedAt,
        timing,
        stageContext,
        served,
        repositoryRoot,
        checkoutRoot,
        workspaceBinding,
        everyReply,
      });
    }
  } catch (error) {
    const failure = terminalHookFailureRecord(error);
    await recordRejectedIngress(io.cwd, timing, failure, startedAt);
    // ADR-0635: unreadable input never blocks a prompt or forces a Stop to continue; a claim is
    // refused instead (ADR-0652). The failure is recorded above.
    io.stderr(`Lervo terminal integration failed (${failure.failureReason}).\n`);
    io.stdout(failedHookAnswer(args, failure.failureReason));
    return 0;
  }
}
