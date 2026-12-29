// The provider hooks that answer outside any turn: a tool call's claim or rules (ADR-0687), a
// session start's base block (ADR-0562 section 4), and a compaction's checkpoint (ADR-0726).
import { HOOK_NO_ANSWER } from "@lervo/adapter-contract";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { answerPreCompact } from "./terminal-checkpoint-hook.js";
import type {
  ParsedPostToolBatchInput,
  ParsedPostToolUseInput,
  ParsedPreCompactInput,
  ParsedPreToolUseInput,
  ParsedSessionStartInput,
  ParsedTerminalHookInput,
} from "./terminal-hook-contract.js";
import { answerKnowledgeHook } from "./terminal-knowledge-hooks.js";
import { answerBatchEnd, answerEveryReplyHook } from "./terminal-every-reply-hook.js";
import { answerAnySessionStart } from "./terminal-session-start-hook.js";
import { worktreeAnswersInstead } from "./session-running-handlers.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import type { CliIo } from "./types.js";
import { answerClaimHook } from "./write-claims.js";

export type TurnlessHookInput =
  | ParsedPreToolUseInput
  | ParsedPostToolUseInput
  | ParsedPostToolBatchInput
  | ParsedSessionStartInput
  | ParsedPreCompactInput;

/** Whether the hook answers outside a turn, as every event but a prompt and a `Stop` does. */
export function isTurnlessInput(
  input: TurnlessHookInput | ParsedTerminalHookInput,
): input is TurnlessHookInput {
  return input.event !== "UserPromptSubmit" && input.event !== "Stop";
}

function answerNothing(io: CliIo): number {
  if (io.answer === undefined) io.stdout(HOOK_NO_ANSWER);
  else io.answer(HOOK_NO_ANSWER);
  return 0;
}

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

/** What a hook outside any turn is served with. */
interface TurnlessHookServices {
  observation: TerminalStageObservationPort;
  /** When the hook started, on the `performance.now()` clock. */
  startedAt: number;
  /** The provider calls of a tool call's line check (ADR-0854); absent, none is made. */
  openAsk?: OpenTurnJudgmentAsk;
}

/**
 * A `PreToolUse` answer: a write's claim, the rules the call's scope selects (ADR-0687), or only
 * the rules for every reply, for the tools the knowledge handler does not send (ADR-0728).
 */
async function answerPreToolUse(
  handler: "claim" | "knowledge" | "every-reply" | null,
  input: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  io: CliIo,
  { observation, startedAt, openAsk }: TurnlessHookServices,
): Promise<number> {
  if (handler === "knowledge")
    await answerKnowledgeHook(input, provider, io, undefined, undefined, undefined, openAsk);
  else if (handler === "every-reply") await answerEveryReplyHook(input, provider, io);
  else await answerClaimAndSettle(input, provider, io, observation, startedAt);
  return 0;
}

/**
 * A tool call's hook: its claim or rules before it. The observation handler is retired (ADR-0700);
 * a session started with CLI 0.80.0 still runs it, and gets an empty answer.
 */
function answerToolHook(
  handler: "claim" | "knowledge" | "every-reply" | "observe" | null,
  input: ParsedPreToolUseInput | ParsedPostToolUseInput,
  provider: TerminalIntegrationProvider,
  io: CliIo,
  services: TurnlessHookServices,
): Promise<number> {
  if (handler !== "observe" && input.event === "PreToolUse")
    return answerPreToolUse(handler, input, provider, io, services);
  return Promise.resolve(answerNothing(io));
}

/**
 * A tool call, a session start, or a compaction: hooks that answer outside any turn. A session's own
 * handler answers nothing once its worktree's settings run it too (ADR-1099).
 */
export async function answerWithoutTurn(
  ingress: {
    readonly handler: "claim" | "knowledge" | "every-reply" | "observe" | null;
    readonly rulePart: number | null;
    readonly provider: TerminalIntegrationProvider;
    readonly input: TurnlessHookInput;
  },
  io: CliIo,
  observation: TerminalStageObservationPort,
  startedAt: number,
  /** The provider calls of a tool call's line check (ADR-0854); absent, none is made. */
  judgment: { readonly openTurnJudgmentAsk?: OpenTurnJudgmentAsk } = {},
): Promise<number> {
  const { handler, rulePart, provider, input } = ingress;
  if (await worktreeAnswersInstead(ingress)) return answerNothing(io);
  const openAsk = judgment.openTurnJudgmentAsk;
  if (input.event === "SessionStart")
    return answerAnySessionStart(rulePart, io, provider, input, startedAt);
  if (input.event === "PreCompact") return answerPreCompact(io, provider, input, startedAt);
  if (input.event === "PostToolBatch") return answerBatchEnd(input, provider, io).then(() => 0);
  return answerToolHook(handler, input, provider, io, {
    observation,
    startedAt,
    ...(openAsk === undefined ? {} : { openAsk }),
  });
}
