// The part of a pre-tool hook's answer its deadline bounds (ADR-0687, delivery): what the
// session's words were sent back for, then the knowledge delivered and checked for the call. A call
// that gets no answer in time, or whose check fails, runs unchecked and is recorded as such, with
// why (rule_71ba2fb3); the hook itself assembles the answer in terminal-knowledge-hooks.ts.
import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import {
  KNOWLEDGE_ACTION_CHARACTERS,
  withProcessCostScope,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import type { ParsedPreToolUseInput } from "./terminal-hook-contract.js";
import {
  terminalHookFailureReason,
  TOOL_HOOK_STORE_BUSY_MS,
  withinTerminalDeadline,
} from "./terminal-hook-budget.js";
import {
  deliverTerminalKnowledge,
  type TerminalKnowledgeAnswer,
  type TerminalKnowledgeCall,
} from "./terminal-knowledge-delivery.js";
import {
  LOCAL_KNOWLEDGE_VERSION_VERIFICATION,
  type KnowledgeGateAction,
} from "./knowledge-action-gate.js";
import type { ObservedKnowledgeCall } from "./terminal-knowledge-delivery-record.js";
import { providerCheckId } from "./knowledge-late-check.js";
import { recordUncheckedActions } from "./terminal-knowledge-enforcement.js";
import { countUncheckedWrites } from "./terminal-turn-rules-record.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { memorySessionLookup } from "./memory-session-agent.js";
import { memorySelectionMeter } from "./terminal-memory-meter.js";
import type { SessionAgent } from "./session-agent.js";
import {
  governingAnswerCharacters,
  repositoryWideAnswerCharacters,
} from "./terminal-knowledge-reading.js";
import type { everyReplyEndingAt } from "./terminal-every-reply-rules.js";
import { sendBackWithinHook } from "./rule-send-back-delivery.js";
import { writtenSendBackWithinHook } from "./written-send-back-delivery.js";
import {
  comparisonWithinHook,
  lessonComparisonKinds,
  type LessonComparison,
} from "./lesson-comparison-delivery.js";

/**
 * Where the observer finds what this answer gives (ADR-0900). A subagent whose transcript the
 * provider does not name keeps the session's, where its call never shows, so it ends unknown.
 */
function observedCallOf(
  { toolUseId, subagentId }: ParsedPreToolUseInput,
  transcriptPath: string,
  reading: KnowledgeDeliveryReading,
): ObservedKnowledgeCall {
  return {
    toolUseId: reading.answeredCalls === undefined ? null : toolUseId,
    transcriptPath:
      (subagentId === undefined
        ? null
        : reading.subagentTranscript?.(transcriptPath, subagentId)) ?? transcriptPath,
  };
}

/** A refusal for something else than the call's own rules, which gives none of them. */
const refusedWith = (text: string): TerminalKnowledgeAnswer => ({
  decision: "deny",
  text,
  given: null,
});

/**
 * The part of a call's answer its deadline bounds: what the session's words were sent back for,
 * then the knowledge delivered and checked for the call. A call that gets no answer in time, or
 * whose check fails, runs unchecked and is recorded as such (rule_71ba2fb3).
 */
export async function checkedKnowledgeAnswer({
  input,
  provider,
  workingDirectory,
  environment,
  now,
  budgetMs,
  reading,
  ending,
  call: { calls, classified, namedPaths, home },
}: {
  input: ParsedPreToolUseInput;
  provider: TerminalIntegrationProvider;
  workingDirectory: string;
  environment: NodeJS.ProcessEnv;
  now: Date;
  budgetMs: number;
  reading: KnowledgeDeliveryReading;
  /** The rules for every reply that end the answer, read beside the check. */
  ending: ReturnType<typeof everyReplyEndingAt>;
  /** The call's actions, whether its reading could tell them, the paths its fields name (null when unread), and the home they resolve against. */
  call: {
    calls: readonly TerminalKnowledgeCall[];
    classified: boolean;
    namedPaths: readonly string[] | null;
    home: string;
  };
}): Promise<{
  answer: TerminalKnowledgeAnswer | null;
  session: { evidenceRoot: string; agent: SessionAgent | null } | null;
  /** What to say of the call's unchecked actions whose record could not be kept. */
  unrecorded: readonly string[];
}> {
  let answering = true;
  const sendBack = sendBackBefore(input, provider, workingDirectory, now, () => answering);
  let session: { evidenceRoot: string; agent: SessionAgent | null } | null = null;
  const deadline = performance.now() + budgetMs;
  const occasion = input.toolUseId ?? now.toISOString();
  const checkId = (action: KnowledgeGateAction) =>
    providerCheckId(input.providerSessionId, occasion, action);
  let uncheckedCause: "deadline" | "check_failed" = "check_failed";
  // Set inside the bounded work, read after it; a holder keeps its type through the closure.
  const compared: { with: LessonComparison | null } = { with: null };
  const answer = await withinTerminalDeadline(deadline, "knowledge_delivery", async (abandoned) => {
    const { evidenceRoot, executionRoot, lookup } = await callSession({
      input,
      provider,
      workingDirectory,
      environment,
      now,
    });
    session = { evidenceRoot, agent: lookup.status === "agent" ? lookup.agent : null };
    // A call denied for the words before it delivers and records nothing: its rules, its gate
    // checks, and its writes come with the same call when the agent makes it next.
    const sentBack = await withProcessCostScope("send_back_wait", () => sendBack);
    if (sentBack !== null) return refusedWith(sentBack);
    const written = await writtenBefore(
      input,
      { evidenceRoot, executionRoot },
      now,
      () => answering && !abandoned.aborted,
    );
    if (written !== null) return refusedWith(written);
    // ADR-0928: refused the same way, once, for the agent to compare the step with its lessons.
    const { agent } = session;
    compared.with = await withProcessCostScope("lesson_comparison", () =>
      comparisonBefore(
        input,
        provider,
        { evidenceRoot, agent, calls, reading, now },
        () => answering && !abandoned.aborted,
      ),
    );
    const request = compared.with?.request ?? null;
    if (request !== null) return refusedWith(request);
    return deliverTerminalKnowledge({
      evidenceRoot,
      executionRoot,
      provider,
      providerSessionId: input.providerSessionId,
      ...(input.subagentId === undefined ? {} : { subagentId: input.subagentId }),
      calls: calls.length === 0 ? [{ kind: "read", paths: [] }] : calls,
      characterLimit: KNOWLEDGE_ACTION_CHARACTERS,
      // ADR-0728: the endings' room comes out of the answer first, so they are never what a
      // provider's limit cuts.
      repositoryWideCharacterLimit: repositoryWideAnswerCharacters(
        reading.contextCharacterLimit - ((await ending)?.text.length ?? 0),
      ),
      // ADR-0823: a denial is this answer whole, ended by the rules for every reply.
      wholeCharacterLimit:
        reading.contextCharacterLimit - ((await ending)?.text.length ?? 0) - "\n\n".length,
      answerCharacterLimit: reading.contextCharacterLimit,
      governingCharacterLimit: governingAnswerCharacters(
        reading.contextCharacterLimit - ((await ending)?.text.length ?? 0),
      ),
      // ADR-0853: the record of this answer names the rules that end it and what its calls do.
      toolAnswer: { ending: await ending, classified: classified && calls.length > 0 },
      occasion,
      agentId: lookup.status === "agent" ? lookup.agent.agentId : null,
      // ADR-0726: a tool hook chooses memory alone in its process, so its clocks time only that.
      memoryMeter: memorySelectionMeter(),
      deadlineMs: deadline,
      busyTimeoutMs: TOOL_HOOK_STORE_BUSY_MS,
      now,
      ...(input.transcriptPath === undefined || reading.modelContexts === undefined
        ? {}
        : {
            transcriptPath: input.transcriptPath,
            observedCall: observedCallOf(input, input.transcriptPath, reading),
          }),
      session: (current) =>
        current.preToolHookObservedAt === null
          ? { ...current, preToolHookObservedAt: now.toISOString() }
          : current,
      enforcement: {
        agent: lookup,
        versionVerification: LOCAL_KNOWLEDGE_VERSION_VERIFICATION,
        // The deadline aborts `abandoned` before the hook goes on, so no check made after it is
        // taken for the answer.
        answering: () => answering && !abandoned.aborted,
        checkId,
        call: { namedPaths, home },
      },
      environment,
    });
  }).catch((error: unknown) => {
    if (terminalHookFailureReason(error) === "hook_deadline_exceeded") uncheckedCause = "deadline";
    return null;
  });
  answering = false;
  // A call this check refused did not run, so it answered no hold (ADR-0928).
  if (answer?.decision === "deny")
    await withProcessCostScope("comparison_refused", async () => compared.with?.answerRefused?.());
  const unrecorded =
    answer === null
      ? await withProcessCostScope("unchecked_record", () =>
          recordUncheckedCall({
            workingDirectory,
            provider,
            input,
            calls,
            now,
            uncheckedCause,
            checkId,
          }),
        )
      : [];
  return { answer, session, unrecorded };
}

/**
 * The roots the call works in and its session's agent. ADR-0693: the agent comes from its launch
 * record; a served hook's environment is the context server's. Records that do not read deliver no
 * agent's rules or memory, and say so; the gate then refuses a commit, push, merge, or claim, whose
 * check it cannot finish.
 */
async function callSession({
  input,
  provider,
  workingDirectory,
  environment,
  now,
}: {
  input: Pick<ParsedPreToolUseInput, "providerSessionId">;
  provider: TerminalIntegrationProvider;
  workingDirectory: string;
  environment: NodeJS.ProcessEnv;
  now: Date;
}) {
  const { evidenceRoot, executionRoot } = await withProcessCostScope("roots", () =>
    resolveTerminalRoots(workingDirectory),
  );
  const lookup = await withProcessCostScope("session_agent", () =>
    memorySessionLookup({
      root: evidenceRoot,
      provider,
      providerSessionId: input.providerSessionId,
      occasion: "delivery",
      occurredAt: now.toISOString(),
      environment,
    }),
  );
  return { evidenceRoot, executionRoot, lookup };
}

/**
 * ADR-0854: what judgments of the session's words sent back since its last call, read beside the
 * roots and the session's agent. A subagent's call is not the session agent's to be told.
 */
function sendBackBefore(
  { transcriptPath, subagentId, providerSessionId }: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  workingDirectory: string,
  now: Date,
  answering: () => boolean,
): Promise<string | null> {
  if (transcriptPath === undefined || subagentId !== undefined) return Promise.resolve(null);
  return resolveTerminalRoots(workingDirectory).then(
    ({ evidenceRoot }) =>
      sendBackWithinHook(
        { evidenceRoot, provider, providerSessionId, transcriptPath, now },
        answering,
      ),
    () => null,
  );
}

/** ADR-0968: refused the same way for a line a commit wrote; a subagent's call is not told. */
async function writtenBefore(
  { subagentId }: ParsedPreToolUseInput,
  roots: Parameters<typeof writtenSendBackWithinHook>[0],
  now: Date,
  answering: () => boolean,
): Promise<string | null> {
  if (subagentId !== undefined) return null;
  return withProcessCostScope("written_send_back", () =>
    writtenSendBackWithinHook(roots, now, answering),
  );
}

/** ADR-0928: the comparison this call is refused for once, only for the session agent's own call. */
function comparisonBefore(
  {
    transcriptPath,
    subagentId,
    toolUseId,
    toolName,
    toolInput,
    providerSessionId,
  }: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  {
    evidenceRoot,
    agent,
    calls,
    reading,
    now,
  }: {
    evidenceRoot: string;
    agent: SessionAgent | null;
    calls: readonly TerminalKnowledgeCall[];
    reading: KnowledgeDeliveryReading;
    now: Date;
  },
  answering: () => boolean,
): Promise<LessonComparison | null> {
  if (agent === null || transcriptPath === undefined || subagentId !== undefined)
    return Promise.resolve(null);
  return comparisonWithinHook(
    {
      evidenceRoot,
      provider,
      providerSessionId,
      agentId: agent.agentId,
      transcriptPath,
      toolUseId: toolUseId ?? null,
      toolName,
      toolInput,
      kinds: lessonComparisonKinds(calls, reading.recordsWork(toolName, toolInput)),
      callMessages: reading.callMessages,
      now,
    },
    answering,
  );
}

/**
 * A call that runs unchecked: each consequential action in it is recorded as `failed_open`, and
 * each write is counted in the turn's rule check (pli_c15a8772). Answers what to say of the actions
 * whose record could not be kept.
 */
async function recordUncheckedCall({
  workingDirectory,
  provider,
  input,
  calls,
  now,
  uncheckedCause,
  checkId,
}: {
  workingDirectory: string;
  provider: TerminalIntegrationProvider;
  input: Pick<ParsedPreToolUseInput, "providerSessionId">;
  calls: readonly TerminalKnowledgeCall[];
  now: Date;
  /** Why the call runs unchecked: its hook ran out of time, or its check failed. */
  uncheckedCause: "deadline" | "check_failed";
  checkId: (action: KnowledgeGateAction) => string;
}): Promise<string[]> {
  const unrecorded = await recordUncheckedActions(
    workingDirectory,
    calls,
    now,
    uncheckedCause,
    checkId,
  );
  await countUncheckedWrites({
    workingDirectory,
    provider,
    providerSessionId: input.providerSessionId,
    calls,
    now,
  });
  return unrecorded;
}
