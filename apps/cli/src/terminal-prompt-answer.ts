// ADR-1101: what a prompt's answer holds: the prepared context, what the session's deliveries add,
// and the rules for every reply at its end, within what the provider shows whole.
import { terminalKnowledgeBootstrapNotice } from "./knowledge-bootstrap.js";
import {
  KNOWLEDGE_ACTION_CHARACTERS,
  sha256,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import {
  fitPromptAnswer,
  promptAnswerRoom,
  WAITING_SECTION,
  type PromptAnswerParts,
  type WaitingSection,
} from "./prompt-answer-sections.js";
import {
  prepareTerminalPromptContext,
  type PreparedTerminalPromptContext,
} from "./terminal-prompt-context.js";
import { MAXIMUM_COMPACT_CONTEXT_BYTES } from "./terminal-context-budget.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { promptKnowledge } from "./terminal-session-knowledge.js";
import { isProviderNotice, knowledgeReading } from "./terminal-knowledge-reading.js";
import {
  everyReplyEndingInTime,
  type LoadedEveryReplyEnding,
} from "./terminal-every-reply-rules.js";
import { deliverPromptMemory } from "./terminal-memory-delivery.js";
import { proposalContextAtPrompt } from "./terminal-proposal-gate.js";
import { stoppedServiceAtPrompt } from "./terminal-stopped-service.js";
import { memorySessionAgent } from "./memory-session-agent.js";
import { newInstructionsNotice, newInstructionsUnread } from "./terminal-new-instructions.js";
import { outgrownCommandLines } from "./terminal-outgrown-command.js";
import { promptOldMessages } from "./terminal-old-messages.js";
import type { ShownOldMessages } from "./old-room-messages.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";
import type { TerminalWorkspaceBinding } from "./terminal-workspace-contract.js";
import { teamAgents } from "./workspace-participants.js";
import { readOwnerDelegate } from "./work-owner-delegate.js";

const answerLimitOf = (provider: TerminalIntegrationProvider): number | null =>
  knowledgeReading(provider)?.wholeAnswerCharacters ?? null;

/** A prompt's prepared context, and what its answer adds to it. */
interface PromptDraft {
  readonly context: PreparedTerminalPromptContext;
  readonly added: Pick<PromptAnswerParts, "knowledge" | "memory" | "waiting">;
  readonly oldMessages: ShownOldMessages | null;
  readonly ending: LoadedEveryReplyEnding | null;
}

interface PromptDraftInput {
  root: string;
  executionRoot: string;
  prompt: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  workspaceBinding: TerminalWorkspaceBinding | null;
  timing: TerminalStageObservationPort;
  observationId: string;
  environment: NodeJS.ProcessEnv;
  transcriptPath: string | undefined;
  deadlineMs: number;
  occurredAt: string;
  /** The longest answer the provider shows whole, or null where none is known. */
  answerLimit: number | null;
  /** The provider wrote the prompt itself, to say that work the agent left running has ended. */
  notice: boolean;
  /** The notice of a repository without knowledge, asked for once the context is ready. */
  bootstrapNotice: () => Promise<string | null>;
  everyReply: Promise<LoadedEveryReplyEnding | null>;
}

/**
 * The rules that end the answer, settled once: what is chosen for the room beside them and the
 * answer itself hold the same ones. A read that comes late is waited for from when the context is
 * prepared, as long as a finished answer would wait for it.
 */
function settledEnding(
  reading: Promise<LoadedEveryReplyEnding | null>,
  prepared: Promise<unknown>,
): Promise<LoadedEveryReplyEnding | null> {
  const either = Promise.race([reading, prepared]).catch(() => null);
  return either.then(() => everyReplyEndingInTime(reading));
}

/**
 * What the record of a provider's notice names of the prepared context (ADR-1112): no workstream and
 * no document, since its answer holds neither.
 */
const NOTHING_SHOWN = {
  workstream: null,
  selectedPointers: [],
  selection: { disposition: "no_candidates", selectedCount: 0 },
} as const satisfies Partial<PreparedTerminalPromptContext>;

/**
 * The text a provider's notice is answered with before the rules (ADR-1112): the session's owner
 * rules where its prompts carry them, and what only its newest ended turn holds, or that it could not
 * be read. The turn the notice opens ends as the newest one, and its end sets a damaged store aside,
 * so a line left for the next prompt would never be told. Every other line that is told once waits
 * there until it is shown.
 */
function noticeContext(
  { governance, unlinkedDocuments, turnEndUnread, summaryChange }: PreparedTerminalPromptContext,
  knowledge: string | null,
): string {
  return [knowledge, governance?.line, unlinkedDocuments?.line, turnEndUnread, summaryChange]
    .filter((text) => typeof text === "string")
    .join("\n\n");
}

/** The writes that mark a prompt's rules and memory as delivered, held until its answer goes out. */
interface HeldMarks {
  knowledge?: () => Promise<void>;
  memory?: () => Promise<void>;
}

/** Marks what the answer carries, one after the other: each reads the session's state and adds to it. */
function marking(
  { knowledge, memory }: HeldMarks,
  carried: { knowledge: string | null; memory: string | null },
): () => Promise<void> {
  return async () => {
    if (carried.knowledge !== null) await knowledge?.();
    if (carried.memory !== null) await memory?.();
  };
}

/**
 * The prompt's context and, for a session whose pre-tool hook never ran, its owner rules
 * (ADR-0687): no tool call will bring them, so the prompt does, once each.
 */
async function promptContextWithKnowledge(input: PromptDraftInput): Promise<PromptDraft> {
  // ADR-0693: the session's agent from its launch record; a served prompt's environment is the
  // context server's. Records that do not read deliver no agent's rules or memory, and say so.
  const sessionAgent = withinTerminalDeadline(input.deadlineMs, "session_agent", () =>
    memorySessionAgent({
      root: input.root,
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      occurredAt: input.occurredAt,
      environment: input.environment,
    }),
  ).catch(() => null);
  const agent = sessionAgent.then((found) => found?.agentId ?? null);
  // The rules and the memory read run side by side, and the rules may be recorded before the memory
  // read sees the store, so the turn starts at the earlier of the two (ADR-0898).
  let knowledgeSeqAtPrompt: number | undefined;
  const opened = (seq: number) => {
    knowledgeSeqAtPrompt = Math.min(knowledgeSeqAtPrompt ?? seq, seq);
  };
  const assembling = prepareTerminalPromptContext({
    root: input.root,
    executionRoot: input.executionRoot,
    prompt: input.prompt,
    provider: input.provider,
    workspaceBinding: input.workspaceBinding,
    timing: input.timing,
    observationId: input.observationId,
    providerSessionId: input.providerSessionId,
    workSession: {
      agent: sessionAgent,
      digest: sha256(`${input.provider}\0${input.providerSessionId}`),
      names: async () =>
        new Map(
          (await teamAgents(input.root)).map(({ agentId, displayName }) => [agentId, displayName]),
        ),
      ownerDelegate: (agentId) => readOwnerDelegate(input.root, agentId),
    },
  });
  const ending = settledEnding(input.everyReply, assembling);
  // What is recorded as delivered must be in the answer, so each part asks for its room when it
  // chooses (ADR-1101). The prepared context is waited for only where its longest would leave less
  // than `enough`; until then the choice runs beside the preparation.
  const room = async (taken: string | null, enough: number): Promise<number> => {
    if (input.answerLimit === null) return Number.POSITIVE_INFINITY;
    const limit = input.answerLimit;
    const endingCharacters = (await ending)?.text.length ?? 0;
    const bootstrapNotice = await input.bootstrapNotice();
    const beside = (baseCharacters: number) =>
      promptAnswerRoom({ baseCharacters, bootstrapNotice, endingCharacters, taken }, limit);
    const least = beside(MAXIMUM_COMPACT_CONTEXT_BYTES);
    return least >= enough ? least : beside((await assembling).additionalContext.length);
  };
  // What a part hands here is marked only when the part is in the answer: one that ends after its
  // deadline hands its mark too late, for a text that went nowhere.
  const marks: HeldMarks = {};
  const knowing = agent.then((agentId) =>
    promptKnowledge({
      evidenceRoot: input.root,
      executionRoot: input.executionRoot,
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      agentId,
      ...(input.transcriptPath === undefined ? {} : { transcriptPath: input.transcriptPath }),
      opened,
      characterLimit: async () =>
        input.answerLimit === null ? null : await room(null, input.answerLimit),
      holdMark: (mark) => void (marks.knowledge = mark),
      deadline: input.deadlineMs,
      now: new Date(input.occurredAt),
    }),
  );
  const [assembled, knowledge, memory, oldMessages] = await Promise.all([
    assembling,
    knowing,
    // ADR-0693: an agent's prompt recalls its own entries by the anchors and subjects it names.
    withinTerminalDeadline(input.deadlineMs, "prompt_memory", async () =>
      deliverPromptMemory({
        evidenceRoot: input.root,
        executionRoot: input.executionRoot,
        provider: input.provider,
        providerSessionId: input.providerSessionId,
        agentId: await agent,
        prompt: input.notice ? null : input.prompt,
        characterLimit: async () =>
          Math.min(
            KNOWLEDGE_ACTION_CHARACTERS,
            await room(await knowing, KNOWLEDGE_ACTION_CHARACTERS),
          ),
        holdMark: (mark) => void (marks.memory = mark),
        ...(input.transcriptPath === undefined ? {} : { transcriptPath: input.transcriptPath }),
        opened,
        deadlineMs: input.deadlineMs,
        now: new Date(input.occurredAt),
      }),
    ).catch(() => null),
    // ADR-0700: the messages the old room rules held for this agent, once each.
    withinTerminalDeadline(input.deadlineMs, "old_messages", async () =>
      promptOldMessages(await sessionAgent, input.environment),
    ).catch(() => null),
  ]);
  const prepared = {
    ...assembled,
    markDelivered: marking(marks, { knowledge, memory }),
    sessionAgentId: await agent,
    ...(knowledgeSeqAtPrompt === undefined ? {} : { knowledgeSeqAtPrompt }),
  };
  if (input.notice)
    return {
      context: {
        ...prepared,
        ...NOTHING_SHOWN,
        additionalContext: noticeContext(assembled, knowledge),
      },
      added: { knowledge: null, memory: null, waiting: [] },
      oldMessages: null,
      ending: await ending,
    };
  const waiting = await waitingSections(input, prepared.sessionAgentId, oldMessages);
  return {
    context: prepared,
    added: { knowledge, memory, waiting },
    oldMessages,
    ending: await ending,
  };
}

/**
 * The sections that wait for a later prompt when this answer has no room for them, in the order
 * they are given room.
 */
async function waitingSections(
  input: PromptDraftInput,
  agentId: string | null,
  oldMessages: ShownOldMessages | null,
): Promise<WaitingSection[]> {
  // After the rest, so a prompt whose context fails never counts as having shown a proposal.
  const proposals = await proposalContextAtPrompt({
    evidenceRoot: input.root,
    executionRoot: input.executionRoot,
    provider: input.provider,
    providerSessionId: input.providerSessionId,
    now: new Date(input.occurredAt),
    deadline: input.deadlineMs,
  });
  const [outgrown, stopped, instructions] = await Promise.all([
    outgrownCommandLines(input, input.environment),
    stoppedServiceAtPrompt({ ...input, agentId }),
    withinTerminalDeadline(input.deadlineMs, "new_instructions", () =>
      newInstructionsNotice({ ...input, evidenceRoot: input.root, emptied: false }),
    ).catch(newInstructionsUnread),
  ]);
  return [
    ...(stopped === null ? [] : [{ name: WAITING_SECTION.stoppedServices, ...stopped }]),
    ...(instructions === null ? [] : [{ name: WAITING_SECTION.newInstructions, ...instructions }]),
    ...(oldMessages === null
      ? []
      : // Settled with the turn's records, which name what the answer showed.
        [{ name: WAITING_SECTION.oldMessages, text: oldMessages.text, shown: async () => {} }]),
    ...(outgrown === null ? [] : [{ name: WAITING_SECTION.outgrownCommands, ...outgrown }]),
    ...(proposals.text === null
      ? []
      : [{ name: WAITING_SECTION.proposals, text: proposals.text, shown: proposals.shown }]),
  ];
}

/**
 * The prompt's context as it is prepared, then the bootstrap notice, then the rules for
 * every reply at its end, after all other Lervo context (ADR-0728), within what the provider shows
 * whole (ADR-1101). The hook reads the rules beside its other steps, so they add no wait of their
 * own.
 */
export async function terminalPromptAnswer(
  input: Omit<PromptDraftInput, "answerLimit" | "bootstrapNotice" | "notice">,
): Promise<PreparedTerminalPromptContext> {
  const answerLimit = answerLimitOf(input.provider);
  const notice = isProviderNotice(input.provider, input.prompt);
  let noticing: Promise<string | null> | undefined;
  // A fresh clone has no generated knowledge; say so instead of implying no matches.
  const bootstrapNotice = () =>
    (noticing ??= notice
      ? Promise.resolve(null)
      : terminalKnowledgeBootstrapNotice({
          root: input.root,
          hookRuntime: process.env.LERVO_TERMINAL_HOOK_RUNTIME,
          now: new Date(input.occurredAt),
        }).catch(() => null));
  const { context, added, oldMessages, ending } = await input.timing.measure(
    "context_assembly",
    () => promptContextWithKnowledge({ ...input, answerLimit, bootstrapNotice, notice }),
  );
  const bootstrap = await bootstrapNotice();
  const answer = fitPromptAnswer(
    { base: context.additionalContext, bootstrapNotice: bootstrap, ending, ...added },
    answerLimit,
  );
  const oldShown = answer.shown.some(({ name }) => name === WAITING_SECTION.oldMessages);
  return {
    ...context,
    additionalContext: answer.text,
    // The workstream ends the prepared context, so a cut there leaves part of it out.
    ...(answer.baseCut ? { workstream: null } : {}),
    ...(oldMessages === null || !oldShown ? {} : { oldMessages }),
    contextShown: async () => {
      for (const section of answer.shown) await section.shown();
    },
    ...(ending === null ? {} : { everyReply: ending }),
  };
}

/**
 * The answer of a prompt that has no prepared context of its own, because its hook failed or the
 * context server could not take it: `base` in its place, then the rules, as above.
 */
export function fallbackPromptAnswer(
  provider: TerminalIntegrationProvider,
  base: string,
  ending: LoadedEveryReplyEnding | null,
): string {
  const none = { knowledge: null, memory: null, waiting: [], bootstrapNotice: null };
  return fitPromptAnswer({ ...none, base, ending }, answerLimitOf(provider)).text;
}

/** How a prompt's hook hands its context to the provider. */
export const promptAnswer = (additionalContext: string) =>
  `${JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext } })}\n`;
