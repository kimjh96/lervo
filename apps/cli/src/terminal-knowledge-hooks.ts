// Where terminal hooks deliver knowledge (ADR-0687, delivery): the session start, a tool call the
// pre-tool hook sends, and a prompt of a session whose pre-tool hook never ran. Each answers within
// its budget and fails open: a hook that cannot deliver says nothing and never blocks the session.
import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { codexKnowledge } from "@lervo/adapter-codex/knowledge";
import type {
  KnowledgeDeliveryReading,
  KnowledgeSessionStartSource,
} from "@lervo/adapter-contract";
import {
  EMPTY_KNOWLEDGE_DELIVERY_SESSION,
  installedRuleParts,
  KNOWLEDGE_ACTION_CHARACTERS,
  KNOWLEDGE_SESSION_START_CHARACTERS,
  providerHookSettingsFiles,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import type { ParsedPreToolUseInput, ParsedSessionStartInput } from "./terminal-hook-contract.js";
import type { CliIo } from "./types.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import {
  deliverTerminalKnowledge,
  type TerminalKnowledgeCall,
} from "./terminal-knowledge-delivery.js";
import {
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";
import { LOCAL_KNOWLEDGE_VERSION_VERIFICATION } from "./knowledge-action-gate.js";
import { recordUncheckedActions } from "./terminal-knowledge-enforcement.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { freshnessContextBeforeCommit } from "./knowledge-freshness-gate.js";
import { proposalContextBeforeTool } from "./terminal-proposal-gate.js";
import {
  checkoutMerges,
  mergeRefusal,
  readCheckoutReleaseHold,
  refuseGhPrMergeReleaseHeld,
} from "./gh-pr-merge-release-held.js";
import {
  refuseGitPushVerifySkipped,
  repositoryHooksOptedIn,
  skipsPushHooks,
} from "./push-verify-skipped.js";
import { memorySessionLookup } from "./memory-session-agent.js";
import type { SessionAgent } from "./session-agent.js";
import { workChangeBeforeTool } from "./terminal-work-change.js";
import { answerWithHeavyCheck, heavyCheckHookRewrite } from "./heavy-check-hook.js";
import { settingsText } from "./hosted-terminal-hooks.js";
import { endedWithEveryReplyRules, everyReplyEndingAt } from "./terminal-every-reply-rules.js";

/**
 * Each provider's knowledge reading. The hook runtime imports only these light entries, never the
 * adapters. A provider without one has no pre-tool hook for knowledge, so its prompts carry its
 * rules; so does a session whose provider never ran its pre-tool hook, such as Codex in a path its
 * owner has not trusted.
 */
const readers: ReadonlyMap<string, KnowledgeDeliveryReading> = new Map([
  ["claude", claudeKnowledge],
  ["codex", codexKnowledge],
]);

/** Whether a provider's deliveries can be observed in its transcript, so one is queued. */
export function knowledgeObservable(provider: string): boolean {
  return knowledgeReading(provider)?.modelContexts !== undefined;
}

/**
 * Whether the model may no longer hold what earlier hooks gave it at this point: a start the
 * provider declares as a reset, or any start or prompt of a provider with no observable signal.
 */
function contextResets(provider: string, source: KnowledgeSessionStartSource | "prompt"): boolean {
  const resets = knowledgeReading(provider)?.contextResetSources ?? "each_prompt";
  return resets === "each_prompt" || (source !== "prompt" && resets.includes(source));
}

export function knowledgeReading(provider: string): KnowledgeDeliveryReading | null {
  return readers.get(provider) ?? null;
}

/**
 * ADR-0719: room a prompt or tool call answer gives the rules that apply to every action the
 * session has not received, beside the rules its scope selects and the rest of the answer. What
 * does not fit comes with the next answer, so a rule is delayed, never left out.
 */
export function repositoryWideAnswerCharacters(contextCharacterLimit: number): number {
  return Math.max(
    KNOWLEDGE_ACTION_CHARACTERS,
    Math.min(4000, contextCharacterLimit - KNOWLEDGE_ACTION_CHARACTERS - 1000),
  );
}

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

/** The largest answer a provider takes into the model's context whole. */
const answerLimit = (provider: TerminalIntegrationProvider) =>
  knowledgeReading(provider)?.contextCharacterLimit ?? KNOWLEDGE_ACTION_CHARACTERS;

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
  if (reading === null) return only("{}\n");
  const workingDirectory = input.workingDirectory ?? cwd;
  // ADR-0728: the rules for every reply end this answer, a refusal included; read beside the rest.
  const ending = everyReplyEndingAt(workingDirectory, "pre_tool", now);
  const deny = async (reason: string) =>
    only(reading.denyAnswer(endedWithEveryReplyRules(reason, await ending)));
  // ADR-0717: decided from the call alone, so an answer whose knowledge work ran out still has it.
  const rewrite = heavyCheckHookRewrite(reading, input, environment);
  // Classified before the deadline starts, so a check that cannot finish knows what it let run.
  let calls: TerminalKnowledgeCall[] = [];
  let classified = true;
  try {
    calls = reading.toolCalls(input.toolName, input.toolInput, workingDirectory);
  } catch {
    calls = [];
    classified = false;
  }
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
  // ADR-0712: between a release merge and its tag, a merge into the checkout's repository is
  // refused, so main stays still until the release is tagged. Only a merge reads the signal.
  const merges = await checkoutMerges(calls, workingDirectory);
  const mergeHeld =
    merges.length === 0
      ? null
      : mergeRefusal(merges, await readCheckoutReleaseHold(workingDirectory));
  if (mergeHeld !== null)
    return deny(
      await refuseGhPrMergeReleaseHeld({
        workingDirectory,
        provider,
        providerSessionId: input.providerSessionId,
        environment,
        now,
        refusal: mergeHeld,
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
      repositoryWideCharacterLimit: repositoryWideAnswerCharacters(reading.contextCharacterLimit),
      answerCharacterLimit: reading.contextCharacterLimit,
      occasion: input.toolUseId ?? now.toISOString(),
      agentId: lookup.status === "agent" ? lookup.agent.agentId : null,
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
      },
    });
  }).catch(() => null);
  answering = false;
  // The call runs unchecked: each consequential action in it is recorded as `failed_open`.
  if (answer === null) await recordUncheckedActions(workingDirectory, calls, now);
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
  const work = await workChangeWithin(session, provider, input.providerSessionId);
  const freshness = await freshnessContextBeforeCommit({ workingDirectory, calls, now });
  const context = [
    answer?.decision === "context" ? answer.text : null,
    proposals.text,
    work,
    freshness,
  ].filter((text): text is string => text !== null && text !== "");
  const answerText = answerWithHeavyCheck(reading, input.toolInput, rewrite, context, await ending);
  return context.length === 0
    ? only(answerText)
    : { answer: answerText, shown: () => proposals.shown() };
}

/** ADR-0700: the line that tells the session's agent its work changed, within its own budget. */
function workChangeWithin(
  session: { evidenceRoot: string; agent: SessionAgent | null } | null,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
): Promise<string | null> {
  if (session === null) return Promise.resolve(null);
  return withinTerminalDeadline(performance.now() + WORK_CHANGE_BUDGET_MS, "work_change", () =>
    workChangeBeforeTool({ ...session!, provider, providerSessionId }),
  ).catch(() => null);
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
      // A prompt starts a turn: the paths a change lists are only the ones this turn wrote. A
      // provider with no observable compaction starts each prompt from an empty delivered set, and
      // its tool calls bring the rules again.
      const { writtenPaths, ...next } = current;
      const reset = contextResets(input.provider, "prompt");
      if (writtenPaths !== undefined || (reset && Object.keys(current.delivered).length > 0))
        await writeTerminalKnowledgeSession(
          input.evidenceRoot,
          input.provider,
          input.providerSessionId,
          reset ? { ...next, ...EMPTY_KNOWLEDGE_DELIVERY_SESSION } : next,
        );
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
