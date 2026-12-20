// Where the pre-tool hook delivers knowledge for one tool call (ADR-0687, delivery); a session start
// and a prompt deliver theirs in terminal-session-knowledge.ts. It answers within its budget and
// fails open: a hook that cannot deliver says nothing and never blocks the session.
import { homedir } from "node:os";

import { HOOK_NO_ANSWER, type KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import {
  KNOWLEDGE_ACTION_CHARACTERS,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import { readCallForDenials } from "@lervo/repository-knowledge-runtime";

import type { ParsedPreToolUseInput } from "./terminal-hook-contract.js";
import type { CliIo } from "./types.js";
import { terminalHookFailureReason, withinTerminalDeadline } from "./terminal-hook-budget.js";
import {
  deliverTerminalKnowledge,
  type TerminalKnowledgeCall,
} from "./terminal-knowledge-delivery.js";
import {
  LOCAL_KNOWLEDGE_VERSION_VERIFICATION,
  type KnowledgeGateAction,
} from "./knowledge-action-gate.js";
import { providerCheckId } from "./knowledge-late-check.js";
import { recordUncheckedActions } from "./terminal-knowledge-enforcement.js";
import { countUncheckedWrites } from "./terminal-turn-rules-record.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { freshnessContextBeforeCommit } from "./knowledge-freshness-gate.js";
import { proposalContextBeforeTool } from "./terminal-proposal-gate.js";
import {
  refuseGitPushVerifySkipped,
  repositoryHooksOptedIn,
  skipsPushHooks,
} from "./push-verify-skipped.js";
import { memorySessionLookup } from "./memory-session-agent.js";
import { memorySelectionMeter } from "./terminal-memory-meter.js";
import type { SessionAgent } from "./session-agent.js";
import { workChangeBeforeTool, type WorkChangeLines } from "./terminal-work-change.js";
import { answerWithHeavyCheck, contextRoom, heavyCheckHookRewrite } from "./heavy-check-hook.js";
import { knowledgeReading, repositoryWideAnswerCharacters } from "./terminal-knowledge-reading.js";

import { endedWithEveryReplyRules, everyReplyEndingAt } from "./terminal-every-reply-rules.js";
import { startRuleLineCheck } from "./rule-line-check.js";
import { sendBackWithinHook } from "./rule-send-back-delivery.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";

/** How long a knowledge hook may take before it answers with nothing. */
export const KNOWLEDGE_HOOK_BUDGET_MS = 3000;
/** How long telling an agent that its work changed may add to a tool call. */
const WORK_CHANGE_BUDGET_MS = 500;
/**
 * Answers the pre-tool hook for one tool call: the rules its scope selects as context, a deny
 * whose reason carries them, or nothing. A call that reads, writes, and acts on nothing Lervo
 * classifies still brings the rules that apply to every action.
 */
export async function answerKnowledgeHook(
  input: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  io: Pick<CliIo, "cwd" | "stdout" | "answer">,
  now: Date = new Date(),
  environment: NodeJS.ProcessEnv = process.env,
  budgetMs: number = KNOWLEDGE_HOOK_BUDGET_MS,
  /** Opens the provider calls of a served call's line check (ADR-0854); absent, none is made. */
  openAsk?: OpenTurnJudgmentAsk,
): Promise<void> {
  const { answer, shown } = await knowledgeHookAnswer(
    input,
    provider,
    io.cwd,
    environment,
    now,
    budgetMs,
  );
  if (io.answer === undefined) io.stdout(answer);
  else {
    io.answer(answer);
    // ADR-0854: a served call's line check starts once the call is answered; the hook never waits
    // for its judgment, which the context server keeps parked.
    if (openAsk !== undefined) lineCheckAfterAnswer(input, provider, io.cwd, openAsk);
  }
  await shown();
}

/** Starts the line check of the session's new words, when the call is the session agent's own. */
function lineCheckAfterAnswer(
  input: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  cwd: string,
  openAsk: OpenTurnJudgmentAsk,
): void {
  const reading = knowledgeReading(provider);
  const { transcriptPath, subagentId, providerSessionId } = input;
  if (reading?.turnMessages === undefined || transcriptPath === undefined) return;
  if (subagentId !== undefined) return;
  void startRuleLineCheck(
    resolveTerminalRoots(input.workingDirectory ?? cwd),
    { provider, providerSessionId, transcriptPath, reading },
    { openAsk, now: () => new Date(), clock: () => performance.now() },
  );
}

/**
 * What the provider's reading tells of one tool call: its actions, or none and `classified`
 * false when the reading fails; for owner-rule denials (ADR-0743, ADR-0808), every path its
 * structured fields name, null when that reading fails.
 */
function readToolCall(
  reading: KnowledgeDeliveryReading,
  input: ParsedPreToolUseInput,
  workingDirectory: string,
  home: string,
): {
  calls: TerminalKnowledgeCall[];
  classified: boolean;
  namedPaths: readonly string[] | null;
} {
  // The after-the-fact audit of denied effects reads each call that ran the same way (ADR-0761).
  const read = readCallForDenials(reading, input.toolName, input.toolInput, workingDirectory, home);
  return { calls: read.calls, classified: read.classified, namedPaths: read.facts.namedPaths };
}

/**
 * A call that runs unchecked: each consequential action in it is recorded as `failed_open`, and
 * each write is counted in the turn's rule check (pli_c15a8772).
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
}): Promise<void> {
  await recordUncheckedActions(workingDirectory, calls, now, uncheckedCause, checkId);
  await countUncheckedWrites({
    workingDirectory,
    provider,
    providerSessionId: input.providerSessionId,
    calls,
    now,
  });
}

async function knowledgeHookAnswer(
  input: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  cwd: string,
  environment: NodeJS.ProcessEnv,
  now: Date,
  budgetMs: number,
): Promise<{ answer: string; shown(): Promise<void> }> {
  const only = (text: string) => ({ answer: text, shown: async () => undefined });
  const reading = knowledgeReading(provider);
  if (reading === null) return only(HOOK_NO_ANSWER);
  const workingDirectory = input.workingDirectory ?? cwd;
  // ADR-0728: the rules for every reply end this answer, a refusal included, by title (ADR-0822);
  // read beside the rest.
  const ending = everyReplyEndingAt(workingDirectory, "pre_tool", now);
  const deny = async (reason: string) =>
    only(reading.denyAnswer(endedWithEveryReplyRules(reason, await ending)));
  // ADR-0717: decided from the call alone, so an answer whose knowledge work ran out still has it.
  const rewrite = heavyCheckHookRewrite(reading, input, environment);
  // Classified before the deadline starts, so a check that cannot finish knows what it let run.
  const home = environment.HOME ?? homedir();
  const { calls, classified, namedPaths } = readToolCall(reading, input, workingDirectory, home);
  // ADR-0704: in a checkout that runs its repository's pre-push check, a push without Git's hooks
  // is refused before anything else, whatever the session's rules say, since nothing would check it.
  if (skipsPushHooks(calls) && (await repositoryHooksOptedIn(workingDirectory)))
    return deny(
      await refuseGitPushVerifySkipped({
        workingDirectory,
        provider,
        providerSessionId: input.providerSessionId,
        environment,
        now,
      }),
    );
  let answering = true;
  // ADR-0854: what judgments of the session's words sent back since its last call, read beside the
  // roots and the session's agent. A subagent's call is not the session agent's to be told.
  const { transcriptPath } = input;
  const sendBack =
    transcriptPath === undefined || input.subagentId !== undefined
      ? Promise.resolve(null)
      : resolveTerminalRoots(workingDirectory).then(
          ({ evidenceRoot }) =>
            sendBackWithinHook(
              {
                evidenceRoot,
                provider,
                providerSessionId: input.providerSessionId,
                transcriptPath,
                now,
              },
              () => answering,
            ),
          () => null,
        );
  let session: { evidenceRoot: string; agent: SessionAgent | null } | null = null;
  const deadline = performance.now() + budgetMs;
  const occasion = input.toolUseId ?? now.toISOString();
  const checkId = (action: KnowledgeGateAction) =>
    providerCheckId(input.providerSessionId, occasion, action);
  let uncheckedCause: "deadline" | "check_failed" = "check_failed";
  const answer = await withinTerminalDeadline(deadline, "knowledge_delivery", async (abandoned) => {
    const { evidenceRoot, executionRoot } = await resolveTerminalRoots(workingDirectory);
    // ADR-0693: the session's agent from its launch record; a served hook's environment is the
    // context server's. Records that do not read deliver no agent's rules or memory, and say so;
    // the gate then holds nothing and records each action of the call as unchecked.
    const lookup = await memorySessionLookup({
      root: evidenceRoot,
      provider,
      providerSessionId: input.providerSessionId,
      occasion: "delivery",
      occurredAt: now.toISOString(),
      environment,
    });
    session = { evidenceRoot, agent: lookup.status === "agent" ? lookup.agent : null };
    // A call denied for the words before it delivers and records nothing: its rules, its gate
    // checks, and its writes come with the same call when the agent makes it next.
    const sentBack = await sendBack;
    if (sentBack !== null) return { decision: "deny" as const, text: sentBack };
    return deliverTerminalKnowledge({
      evidenceRoot,
      executionRoot,
      provider,
      providerSessionId: input.providerSessionId,
      calls: calls.length === 0 ? [{ kind: "read", paths: [] }] : calls,
      characterLimit: KNOWLEDGE_ACTION_CHARACTERS,
      // ADR-0728: the endings' room comes out of the answer first, so they are never what a
      // provider's limit cuts.
      repositoryWideCharacterLimit: repositoryWideAnswerCharacters(
        reading.contextCharacterLimit - ((await ending)?.length ?? 0),
      ),
      // ADR-0823: a denial is this answer whole, ended by the rules for every reply.
      wholeCharacterLimit:
        reading.contextCharacterLimit - ((await ending)?.length ?? 0) - "\n\n".length,
      answerCharacterLimit: reading.contextCharacterLimit,
      occasion,
      agentId: lookup.status === "agent" ? lookup.agent.agentId : null,
      // ADR-0726: a tool hook chooses memory alone in its process, so its clocks time only that.
      memoryMeter: memorySelectionMeter(),
      deadlineMs: deadline,
      now,
      ...(input.transcriptPath === undefined || reading.modelContexts === undefined
        ? {}
        : { transcriptPath: input.transcriptPath }),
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
  if (answer === null)
    await recordUncheckedCall({
      workingDirectory,
      provider,
      input,
      calls,
      now,
      uncheckedCause,
      checkId,
    });
  if (answer?.decision === "deny") return deny(answer.text);
  // ADR-0687: a call the acknowledgement gate let run is offered the proposals it touches, after
  // that gate, so a refused call is never offered one.
  const proposals = await proposalContextBeforeTool({
    workingDirectory,
    provider,
    providerSessionId: input.providerSessionId,
    calls: classified ? calls : "unclassified",
    now,
  });
  const freshness = await freshnessContextBeforeCommit({ workingDirectory, calls, now });
  const present = (texts: readonly (string | null | undefined)[]) =>
    texts.filter((text): text is string => typeof text === "string" && text !== "");
  const knowledge = answer?.decision === "context" ? answer.text : null;
  // pli_88758379: the work lines take only the room the provider's limit leaves, so a call they
  // tell is never one the provider cut to a preview.
  const room = contextRoom(
    reading.contextCharacterLimit,
    rewrite,
    present([knowledge, proposals.text, freshness]),
    await ending,
  );
  const work = await workChangeWithin(session, provider, input, now, room);
  const context = present([knowledge, proposals.text, work?.text, freshness]);
  const answerText = answerWithHeavyCheck(reading, input.toolInput, rewrite, context, await ending);
  return context.length === 0
    ? only(answerText)
    : {
        answer: answerText,
        shown: async () => {
          await proposals.shown();
          await work?.shown();
        },
      };
}

/** ADR-0700: the line that tells the session's agent its work changed, within its own budget. */
function workChangeWithin(
  session: { evidenceRoot: string; agent: SessionAgent | null } | null,
  provider: TerminalIntegrationProvider,
  {
    providerSessionId,
    subagentId,
  }: Pick<ParsedPreToolUseInput, "providerSessionId" | "subagentId">,
  now: Date,
  room: number,
): Promise<WorkChangeLines | null> {
  if (session === null) return Promise.resolve(null);
  // The read stops at the budget too, so it leaves nothing running for the server to wait on.
  const deadlineMs = performance.now() + WORK_CHANGE_BUDGET_MS;
  return withinTerminalDeadline(deadlineMs, "work_change", async (answeredWithout) => {
    const lines = await workChangeBeforeTool({
      ...session!,
      provider,
      providerSessionId,
      deadlineMs,
      answeredWithout,
      now,
      room,
      ...(subagentId === undefined ? {} : { subagentId }),
    });
    if (!answeredWithout.aborted) return lines;
    // pli_fe059a9c: the answer went out without these lines, so the calls they took go back.
    await lines?.withheld();
    return null;
  }).catch(() => null);
}
