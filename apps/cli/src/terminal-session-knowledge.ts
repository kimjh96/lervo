// Knowledge a terminal hook delivers outside a tool call (ADR-0687, delivery): at a session start,
// and at a prompt of a session whose pre-tool hook never ran. Each answers within its deadline and
// fails open, never blocking the session: a prompt that cannot deliver says nothing, and a start
// says it could not, with the failure's code.
import type { KnowledgeSessionStartSource } from "@lervo/adapter-contract";
import {
  KNOWLEDGE_ACTION_CHARACTERS,
  KNOWLEDGE_SESSION_START_CHARACTERS,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import type { ParsedSessionStartInput } from "./terminal-hook-contract.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { deliverTerminalKnowledge } from "./terminal-knowledge-delivery.js";
import {
  emptiedKnowledgeSession,
  readTerminalKnowledgeSession,
  type HoldDeliveredMark,
} from "./terminal-knowledge-session.js";
import { startFailureLine, terminalStartFailure } from "./terminal-start-failures.js";
import { startPromptTurn } from "./terminal-turn-rules-record.js";
import { rulePartHandlersAt, type CountedStart } from "./session-running-handlers.js";
import {
  answerLimit,
  contextResets,
  knowledgeObservable,
  knowledgeReading,
  repositoryWideAnswerCharacters,
} from "./terminal-knowledge-reading.js";

/**
 * Whether part handlers carry the rules that apply to every action at this start, from the
 * settings files the provider merges into the session. A resume keeps what the session held, and
 * a provider without a reading has no part handlers.
 */
async function partHandlersCarry(
  start: CountedStart & { readonly source: KnowledgeSessionStartSource },
): Promise<boolean> {
  if (knowledgeReading(start.provider) === null || start.source === "resume") return false;
  return (await rulePartHandlersAt(start)) > 0;
}

/**
 * A session start's knowledge: the version and the rules that apply to every action that no part
 * handler of this start carries (ADR-0719), with the count of rules later reads and actions bring.
 * A source after which the model no longer holds earlier deliveries empties the session's
 * delivered set first; a provider without a reading declares no source, so every start empties it.
 * A start inside a subagent empties and fills that subagent's set, and no part handler carries
 * rules for it (ADR-0941).
 */
export async function sessionStartKnowledge(input: {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  session: ParsedSessionStartInput;
  agentId: string | null;
  conversationId?: string | null;
  /** The room the start's answer has for knowledge (ADR-0919); all of it is recorded as delivered. */
  characterLimit: number;
  deadline: number;
  now: Date;
}): Promise<string | null> {
  let answering = true;
  const { deadline } = input;
  const answer = await withinTerminalDeadline(deadline, "session_start_knowledge", async () => {
    const { subagentId } = input.session;
    const carry =
      subagentId === undefined &&
      (await partHandlersCarry({
        provider: input.provider,
        evidenceRoot: input.evidenceRoot,
        executionRoot: input.executionRoot,
        source: input.session.source,
        providerSessionId: input.session.providerSessionId,
      }).catch(() => false));
    return deliverTerminalKnowledge({
      evidenceRoot: input.evidenceRoot,
      executionRoot: input.executionRoot,
      provider: input.provider,
      providerSessionId: input.session.providerSessionId,
      ...(subagentId === undefined ? {} : { subagentId }),
      calls: [{ kind: "session_start" }],
      characterLimit: Math.min(KNOWLEDGE_SESSION_START_CHARACTERS, input.characterLimit),
      textCharacterLimit: input.characterLimit,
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
          ? emptiedKnowledgeSession(current, input.now)
          : current,
      answering: () => answering,
    });
  }).catch((error: unknown) => ({
    decision: "context" as const,
    // Without it the session reads the answer as one no rule applied to (pli_dcd2902f).
    text: startFailureLine(terminalStartFailure("knowledge", error)),
  }));
  answering = false;
  return answer.decision === "none" ? null : answer.text;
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
  /** Told the store's newest sequence before a delivery of this prompt records anything. */
  opened?: (knowledgeSeq: number) => void;
  /** The characters this knowledge may take in the answer, or null for no such bound. */
  characterLimit: () => Promise<number | null>;
  /** Receives the write that marks these rules as delivered; without it, it is written at once. */
  holdMark?: HoldDeliveredMark;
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
    const room = await input.characterLimit();
    return deliverTerminalKnowledge({
      evidenceRoot: input.evidenceRoot,
      executionRoot: input.executionRoot,
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      calls: [{ kind: "prompt" }],
      ...(room === null ? {} : { textCharacterLimit: room }),
      characterLimit: KNOWLEDGE_ACTION_CHARACTERS,
      repositoryWideCharacterLimit: repositoryWideAnswerCharacters(answerLimit(input.provider)),
      answerCharacterLimit: answerLimit(input.provider),
      occasion: `prompt:${input.now.toISOString()}`,
      agentId: input.agentId,
      deadlineMs: input.deadline,
      now: input.now,
      ...(input.opened === undefined ? {} : { opened: input.opened }),
      ...(input.holdMark === undefined ? {} : { holdMark: input.holdMark }),
      ...(input.transcriptPath === undefined || !knowledgeObservable(input.provider)
        ? {}
        : { transcriptPath: input.transcriptPath }),
      session: (stored) =>
        contextResets(input.provider, "prompt")
          ? emptiedKnowledgeSession(stored, input.now)
          : stored,
      answering: () => answering,
    });
  }).catch(() => null);
  answering = false;
  return answer === null || answer.decision === "none" ? null : answer.text;
}
