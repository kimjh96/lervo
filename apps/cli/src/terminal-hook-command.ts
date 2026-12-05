import { formatDegradedTerminalContext } from "./terminal-compact-format.js";
import { withTerminalSnapshotDeadline } from "./terminal-repository-snapshot.js";
import { parseArgs } from "node:util";

import { type TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import {
  newTerminalIdentifier,
  TERMINAL_HOOK_BUILD_DIGEST,
  TERMINAL_OBSERVATION_POLICY_VERSION,
  unmanagedTerminalCoordinates,
} from "./terminal-event-coordinates.js";
import type {
  ParsedPostToolUseInput,
  ParsedPreToolUseInput,
  UnmanagedTerminalCoordinates,
} from "./terminal-hook-contract.js";
import { parseTerminalHookIngress } from "./terminal-hook-input.js";
import { prepareAndRecordTerminalPrompt } from "./terminal-prompt-hook.js";
import { completeTerminalHookTurn } from "./terminal-stop-hook.js";
import { stopAnswer } from "./terminal-stop-answer.js";
import {
  answerReenteredStop,
  answerStopWithoutContext,
  reconcileStop,
  withTextHandoffBlock,
} from "./terminal-stop-decision.js";
import {
  budgetTerminalStages,
  terminalHookFailureReason,
  TERMINAL_HOOK_BUDGET_MS,
  withinTerminalDeadline,
} from "./terminal-hook-budget.js";
import { prepareTerminalBaseContext } from "./terminal-degraded-context.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";
import { recordTerminalStageObservation } from "./terminal-stage-persistence.js";
import { preparedTerminalTurnExpectation } from "./terminal-turn-observation.js";
import {
  attachTerminalWorkspace,
  TerminalWorkspaceIsolationError,
  type TerminalWorkspaceBinding,
} from "./terminal-workspace-lifecycle.js";
import type { CliIo, CliServices } from "./types.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { answerClaimHook, unverifiedClaimAnswer } from "./write-claims.js";
import { answerAnySessionStart } from "./terminal-session-start-hook.js";
import { answerKnowledgeHook } from "./terminal-knowledge-hooks.js";
import { rulePartOf } from "./terminal-rule-part-hook.js";

/**
 * Claims at first write (Lervo ADE coordination). A claim that took the scheduler lock finishes
 * before the hook returns, so its process never exits holding the lock, and a context server
 * answers first and drains it before the next request.
 */
async function answerClaimAndSettle(
  input: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  io: CliIo,
  observation: TerminalStageObservationPort,
  startedAt: number,
): Promise<void> {
  const locked: Promise<unknown>[] = [];
  const answer = await answerClaimHook(input, provider, io.cwd, {
    hookStartedAt: startedAt,
    trackWork: (work, name) => {
      locked.push(work);
      observation.trackWork?.(work, name);
    },
  });
  if (io.answer === undefined) io.stdout(answer);
  else io.answer(answer);
  await Promise.all(locked);
}

/** A `PreToolUse` answer: a write's claim, or the rules the call's scope selects (ADR-0687). */
async function answerPreToolUse(
  handler: "claim" | "knowledge" | null,
  input: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  io: CliIo,
  observation: TerminalStageObservationPort,
  startedAt: number,
): Promise<number> {
  if (handler === "knowledge") await answerKnowledgeHook(input, provider, io);
  else await answerClaimAndSettle(input, provider, io, observation, startedAt);
  return 0;
}

/**
 * A tool call's hook: its claim or rules before it. The observation handler is retired (ADR-0700);
 * a session started with CLI 0.80.0 still runs it, and gets an empty answer.
 */
function answerToolHook(
  handler: "claim" | "knowledge" | "observe" | null,
  input: ParsedPreToolUseInput | ParsedPostToolUseInput,
  provider: TerminalIntegrationProvider,
  io: CliIo,
  observation: TerminalStageObservationPort,
  startedAt: number,
): Promise<number> {
  if (handler !== "observe" && input.event === "PreToolUse")
    return answerPreToolUse(handler, input, provider, io, observation, startedAt);
  if (io.answer === undefined) io.stdout("{}\n");
  else io.answer("{}\n");
  return Promise.resolve(0);
}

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
    : "{}\n";
}

/** The hook's provider, contract, and parsed input, or an ingress failure. */
async function parseTerminalHookArguments(args: string[], io: CliIo) {
  const parsed = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: {
      provider: { type: "string" },
      contract: { type: "string" },
      claim: { type: "boolean" },
      knowledge: { type: "boolean" },
      observe: { type: "boolean" },
      "rule-part": { type: "string" },
    },
  });
  if (parsed.values.provider !== "codex" && parsed.values.provider !== "claude")
    throw new Error("--provider must be codex or claude.");
  const provider: TerminalIntegrationProvider = parsed.values.provider;
  if (parsed.values.contract !== "1" && parsed.values.contract !== "2")
    throw new Error("Unsupported terminal integration contract.");
  if (io.stdin === undefined) throw new Error("Provider hook input is unavailable.");
  const input = parseTerminalHookIngress(await io.stdin());
  // Only the claim and knowledge handlers answer a tool call, so the launcher can defer a claim
  // unread; each handler is its own provider hook entry. The retired observation handler
  // (ADR-0700) is still accepted, at both ends of a call, and answers nothing.
  const flags = (["claim", "knowledge", "observe"] as const).filter(
    (flag) => parsed.values[flag] === true,
  );
  if (flags.length > 1) throw new Error("A hook handler claims, delivers knowledge, or observes.");
  const handler = flags[0] ?? null;
  const toolCall = input.event === "PreToolUse" || input.event === "PostToolUse";
  if ((handler !== null) !== toolCall)
    throw new Error("Only the claim, knowledge, and observation handlers answer a tool call.");
  if (input.event === "PostToolUse" && handler !== "observe")
    throw new Error("Only the observation handler answers PostToolUse.");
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

const promptAnswer = (additionalContext: string) =>
  `${JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext } })}\n`;

export function runTerminalHookCommand(
  args: string[],
  io: CliIo,
  services: Pick<CliServices, "createTerminalStageObservation">,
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

async function executeTerminalHookCommand(
  args: string[],
  io: CliIo,
  services: Pick<CliServices, "createTerminalStageObservation">,
  startedAt: number,
): Promise<number> {
  const observation = services.createTerminalStageObservation(TERMINAL_HOOK_BUILD_DIGEST);
  const timing = budgetTerminalStages(observation, startedAt);
  try {
    const ingress = await timing.measure("ingress_integrity", () =>
      parseTerminalHookArguments(args, io),
    );
    const { provider, contractId, input } = ingress;
    if (input.event === "PreToolUse" || input.event === "PostToolUse")
      return answerToolHook(ingress.handler, input, provider, io, observation, startedAt);
    if (input.event === "SessionStart")
      return answerAnySessionStart(ingress.rulePart, io, provider, input, startedAt);
    if (input.event === "Stop" && input.stopHookActive)
      return answerReenteredStop(input, provider, io, startedAt);
    const coordinates = unmanagedTerminalCoordinates(provider, input);
    const stageContext: {
      root: string;
      coordinates: UnmanagedTerminalCoordinates;
      observationId: string;
    } = {
      root: io.cwd,
      coordinates,
      observationId: newTerminalIdentifier("tobs"),
    };
    let repositoryRoot: string | undefined;
    let checkoutRoot: string | undefined;
    /** Whether a served prompt already delivered its answer (ADR-0636). */
    let answered = false;
    let workspaceBinding: TerminalWorkspaceBinding | null = null;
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
          await recordTerminalStageObservation({
            root,
            coordinates,
            observationId,
            hookEvent: input.event,
            timing,
            outcome: "completed",
            policyVersion: TERMINAL_OBSERVATION_POLICY_VERSION,
          });
          io.stdout(
            `${JSON.stringify({
              decision: "block",
              reason: `Lervo blocked terminal workspace attachment.\n${error.code}: run lervo workspace inspect --json and recover only this assignment workspace.`,
            })}\n`,
          );
          return 0;
        }
        // ADR-0636: a served prompt is answered once its context is prepared and recorded after.
        const answer = io.answer;
        const additionalContext = await prepareAndRecordTerminalPrompt({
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
          environment: process.env,
          ...(answer === undefined
            ? {}
            : {
                deliver: (prepared: string) => {
                  answered = true;
                  answer(promptAnswer(prepared));
                },
              }),
        });
        if (!answered) io.stdout(promptAnswer(additionalContext));
        return 0;
      }
      // Claims, then unbacked names, each block the first `Stop` once (ADE coordination; pli_e3e1ed02).
      const claims = await timing.measure("lifecycle_inspection", () =>
        reconcileStop(input, provider, io.cwd, startedAt, false),
      );
      const expectation = await timing.measure("lifecycle_inspection", () =>
        preparedTerminalTurnExpectation(root, coordinates, provider, input.providerSessionId),
      );
      const blockReason = await withTextHandoffBlock(claims, root, provider, input, expectation);
      if (expectation === null)
        return answerStopWithoutContext(timing, io, blockReason, {
          root,
          executionRoot,
          provider,
          coordinates,
          providerSessionId: input.providerSessionId,
          occurredAt,
        });
      stageContext.observationId = expectation.observationId;
      // ADR-0636: only a worker's Stop decides its block after inspection; any other Stop knows
      // its answer, so a served one answers as soon as the turn's repository is captured, and
      // records after. The provider may start the next turn then, and its edits must not count as
      // this turn's.
      const answer = io.answer;
      const answerAtCapture =
        answer !== undefined && expectation.workspaceBinding?.executionKind !== "worker"
          ? () => {
              answered = true;
              answer(stopAnswer(blockReason));
            }
          : undefined;
      return await completeTerminalHookTurn({
        reconciliationBlock: blockReason,
        ...(answerAtCapture === undefined ? {} : { onRepositoryCaptured: answerAtCapture }),
        root,
        executionRoot,
        coordinates,
        input,
        provider,
        contractId,
        occurredAt,
        expectation,
        timing,
        io,
      });
    } catch (error) {
      const failureReason = terminalHookFailureReason(error);
      // A delivered prompt needs no fallback, so its base context is never prepared.
      const baseContext =
        !answered && input.event === "UserPromptSubmit" && repositoryRoot !== undefined
          ? prepareTerminalBaseContext(
              repositoryRoot,
              startedAt + TERMINAL_HOOK_BUDGET_MS,
              checkoutRoot,
            )
          : Promise.resolve([]);
      await withinTerminalDeadline(startedAt + TERMINAL_HOOK_BUDGET_MS, "failure_record", () =>
        recordTerminalStageObservation({
          ...stageContext,
          hookEvent: input.event,
          timing,
          outcome: "failed",
          failureReason,
          policyVersion: TERMINAL_OBSERVATION_POLICY_VERSION,
        }),
      ).catch(() => undefined);
      // A delivered context stays delivered; a failure after it loses only its records.
      if (answered) return 0;
      if (input.event === "UserPromptSubmit") {
        const lines = await baseContext;
        io.stdout(
          `${JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: formatDegradedTerminalContext(lines, failureReason, workspaceBinding) } })}\n`,
        );
      } else io.stdout("{}\n");
      return 0;
    }
  } catch (error) {
    const failureReason = terminalHookFailureReason(error);
    const observationId = newTerminalIdentifier("tobs");
    // Rejected ingress has no trustworthy provider session or hook event. Keep it unattributed.
    await withinTerminalDeadline(
      startedAt + TERMINAL_HOOK_BUDGET_MS,
      "failure_record",
      async () => {
        const root = (await resolveTerminalRoots(io.cwd)).evidenceRoot;
        await recordTerminalStageObservation({
          root,
          coordinates: {
            runId: `run_unattributed_${observationId.slice(5)}`,
            sessionId: `ses_unattributed_${observationId.slice(5)}`,
          },
          observationId,
          timing,
          outcome: "failed",
          failureReason,
          policyVersion: TERMINAL_OBSERVATION_POLICY_VERSION,
        });
      },
    ).catch(() => undefined);
    // ADR-0635: unreadable input never blocks a prompt or forces a Stop to continue; a claim is
    // refused instead (ADR-0652). The failure is recorded above.
    io.stderr(`Lervo terminal integration failed (${failureReason}).\n`);
    io.stdout(failedHookAnswer(args, failureReason));
    return 0;
  }
}
