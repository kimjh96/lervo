// Where terminal hooks deliver knowledge (ADR-0687, delivery): the session start, a tool call the
// pre-tool hook sends, and a prompt of a session whose pre-tool hook never ran. Each answers within
// its budget and fails open: a hook that cannot deliver says nothing and never blocks the session.
import { homedir } from "node:os";

import {
  HOOK_NO_ANSWER,
  type KnowledgeDeliveryReading,
  type KnowledgeSessionStartSource,
} from "@lervo/adapter-contract";
import {
  EMPTY_KNOWLEDGE_DELIVERY_SESSION,
  installedRuleParts,
  KNOWLEDGE_ACTION_CHARACTERS,
  KNOWLEDGE_SESSION_START_CHARACTERS,
  providerHookSettingsFiles,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import { readCallForDenials } from "@lervo/repository-knowledge-runtime";

import type { ParsedPreToolUseInput, ParsedSessionStartInput } from "./terminal-hook-contract.js";
import type { CliIo } from "./types.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import {
  deliverTerminalKnowledge,
  type TerminalKnowledgeCall,
} from "./terminal-knowledge-delivery.js";
import { readTerminalKnowledgeSession } from "./terminal-knowledge-session.js";
import { LOCAL_KNOWLEDGE_VERSION_VERIFICATION } from "./knowledge-action-gate.js";
import { recordUncheckedActions } from "./terminal-knowledge-enforcement.js";
import { countUncheckedWrites, startPromptTurn } from "./terminal-turn-rules-record.js";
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
import { settingsText } from "./hosted-terminal-hooks.js";
import {
  answerLimit,
  contextResets,
  knowledgeObservable,
  knowledgeReading,
  repositoryWideAnswerCharacters,
} from "./terminal-knowledge-reading.js";

import { endedWithEveryReplyRules, everyReplyEndingAt } from "./terminal-every-reply-rules.js";

/**
 * Whether part handlers carry the rules that apply to every action at this start, from the
 * settings files the provider merges into the session. A resume keeps what the session held, and
 * a provider without a reading has no part handlers.
 */
async function partHandlersCarry(
  provider: TerminalIntegrationProvider,
  executionRoot: string,
  source: KnowledgeSessionStartSource,
): Promise<boolean> {
  if (knowledgeReading(provider) === null || source === "resume") return false;
  const files = providerHookSettingsFiles(provider, executionRoot);
  const settings = (await Promise.all(files.map(settingsText))).filter(
    (text): text is string => text !== null,
  );
  return installedRuleParts(provider, settings, source) > 0;
}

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
  else io.answer(answer);
  await shown();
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
  let session: { evidenceRoot: string; agent: SessionAgent | null } | null = null;
  const deadline = performance.now() + budgetMs;
  const answer = await withinTerminalDeadline(deadline, "knowledge_delivery", async () => {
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
      occasion: input.toolUseId ?? now.toISOString(),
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
        answering: () => answering,
        call: { namedPaths, home },
      },
      environment,
    });
  }).catch(() => null);
  answering = false;
  // The call runs unchecked: each consequential action in it is recorded as `failed_open`, and
  // each write is counted in the turn's rule check (pli_c15a8772).
  if (answer === null) {
    await recordUncheckedActions(workingDirectory, calls, now);
    await countUncheckedWrites({
      workingDirectory,
      provider,
      providerSessionId: input.providerSessionId,
      calls,
      now,
    });
  }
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

/**
 * A session start's knowledge: the version and the rules that apply to every action that no part
 * handler of this start carries (ADR-0719), with the count of rules later reads and actions bring.
 * A source after which the model no longer holds earlier deliveries empties the session's
 * delivered set first; a provider without a reading declares no source, so every start empties it.
 */
export async function sessionStartKnowledge(input: {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  session: ParsedSessionStartInput;
  agentId: string | null;
  conversationId?: string | null;
  deadline: number;
  now: Date;
}): Promise<string | null> {
  let answering = true;
  const { deadline } = input;
  const answer = await withinTerminalDeadline(deadline, "session_start_knowledge", async () => {
    const carry = await partHandlersCarry(
      input.provider,
      input.executionRoot,
      input.session.source,
    ).catch(() => false);
    return deliverTerminalKnowledge({
      evidenceRoot: input.evidenceRoot,
      executionRoot: input.executionRoot,
      provider: input.provider,
      providerSessionId: input.session.providerSessionId,
      calls: [{ kind: "session_start" }],
      characterLimit: KNOWLEDGE_SESSION_START_CHARACTERS,
      partHandlersCarry: carry,
      answerCharacterLimit: answerLimit(input.provider),
      occasion: `session_start:${input.now.toISOString()}`,
      agentId: input.agentId,
      conversationId: input.conversationId ?? null,
      deadlineMs: deadline,
      now: input.now,
      // Only a provider whose reading can settle an observation queues one.
      ...(input.session.transcriptPath === undefined || !knowledgeObservable(input.provider)
        ? {}
        : { transcriptPath: input.session.transcriptPath }),
      session: (current) =>
        contextResets(input.provider, input.session.source)
          ? { ...current, ...EMPTY_KNOWLEDGE_DELIVERY_SESSION }
          : current,
      answering: () => answering,
    });
  }).catch(() => null);
  answering = false;
  return answer === null || answer.decision === "none" ? null : answer.text;
}

/**
 * A prompt's knowledge, only for a session whose pre-tool hook has not run: no tool call will bring
 * its rules, so the prompt does, once each. A provider that cannot say when its context was
 * compacted starts each of its prompts from an empty delivered set.
 */
export async function promptKnowledge(input: {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  agentId: string | null;
  transcriptPath?: string;
  deadline: number;
  now: Date;
}): Promise<string | null> {
  let answering = true;
  const answer = await withinTerminalDeadline(input.deadline, "prompt_knowledge", async () => {
    const current = await readTerminalKnowledgeSession(
      input.evidenceRoot,
      input.provider,
      input.providerSessionId,
    );
    if (current.preToolHookObservedAt !== null) {
      const reset = contextResets(input.provider, "prompt");
      await startPromptTurn({ ...input, current, reset });
      return null;
    }
    return deliverTerminalKnowledge({
      evidenceRoot: input.evidenceRoot,
      executionRoot: input.executionRoot,
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      calls: [{ kind: "prompt" }],
      characterLimit: KNOWLEDGE_ACTION_CHARACTERS,
      repositoryWideCharacterLimit: repositoryWideAnswerCharacters(answerLimit(input.provider)),
      answerCharacterLimit: answerLimit(input.provider),
      occasion: `prompt:${input.now.toISOString()}`,
      agentId: input.agentId,
      deadlineMs: input.deadline,
      now: input.now,
      ...(input.transcriptPath === undefined || !knowledgeObservable(input.provider)
        ? {}
        : { transcriptPath: input.transcriptPath }),
      session: (stored) =>
        contextResets(input.provider, "prompt")
          ? { ...stored, ...EMPTY_KNOWLEDGE_DELIVERY_SESSION }
          : stored,
      answering: () => answering,
    });
  }).catch(() => null);
  answering = false;
  return answer === null || answer.decision === "none" ? null : answer.text;
}
