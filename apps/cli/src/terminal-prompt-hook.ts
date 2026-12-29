import { openProjectStorage } from "@lervo/project-storage";
import {
  absentTerminalTranscript,
  terminalTranscriptPosition,
} from "@lervo/repository-knowledge-runtime";
import { setReachedCheckoutsAside } from "./terminal-turn-reached-checkouts.js";
import { terminalKnowledgeBootstrapNotice } from "./knowledge-bootstrap.js";
import {
  KNOWLEDGE_ACTION_CHARACTERS,
  sha256,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import { writeTerminalActivationReceipt } from "./terminal-activation-state.js";
import {
  newTerminalIdentifier,
  TERMINAL_OBSERVATION_POLICY_VERSION,
} from "./terminal-event-coordinates.js";
import { countTerminalText } from "./terminal-instruction-capture.js";
import {
  prepareTerminalPromptContext,
  type PreparedTerminalPromptContext,
} from "./terminal-prompt-context.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { recordTerminalStageObservation } from "./terminal-stage-persistence.js";
import { writeLearnedNoticeCursor } from "./learned-notice-state.js";
import { markUnlinkedTold } from "./terminal-freshness-turn-end.js";
import { markTurnGovernanceShown } from "./turn-governance.js";
import { recordPreparedTerminalContext } from "./terminal-turn-observation.js";
import { launchTerminalTurnSettlements } from "./terminal-turn-settlement-lease.js";
import { promptKnowledge } from "./terminal-session-knowledge.js";
import {
  endedWithEveryReplyRules,
  everyReplyEndingInTime,
  type LoadedEveryReplyEnding,
} from "./terminal-every-reply-rules.js";
import { transcriptLengthBefore } from "./terminal-knowledge-observation-wait.js";
import { recordPromptRuleForms } from "./terminal-prompt-rule-forms.js";
import { deliverPromptMemory } from "./terminal-memory-delivery.js";
import { proposalContextAtPrompt } from "./terminal-proposal-gate.js";
import { memorySessionAgent } from "./memory-session-agent.js";
import { outgrownCommandLines } from "./terminal-outgrown-command.js";
import { promptOldMessages, promptOldMessagesShown } from "./terminal-old-messages.js";
import type { UnmanagedTerminalCoordinates } from "./terminal-hook-contract.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";
import type { TerminalWorkspaceBinding } from "./terminal-workspace-contract.js";
import { teamAgents } from "./workspace-participants.js";
import { readOwnerDelegate } from "./work-owner-delegate.js";

/**
 * The prompt's context and, for a session whose pre-tool hook never ran, its owner rules
 * (ADR-0687): no tool call will bring them, so the prompt does, once each.
 */
async function promptContextWithKnowledge(input: {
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
}): Promise<PreparedTerminalPromptContext> {
  // ADR-0693: the session's agent from its launch record; a served prompt's environment is the
  // context server's. Records that do not read deliver no agent's rules or memory, and say so.
  const sessionAgent = withinTerminalDeadline(input.deadlineMs, "session_agent", () =>
    memorySessionAgent({
      root: input.root,
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      occasion: "delivery",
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
  const [assembled, knowledge, memory, oldMessages] = await Promise.all([
    prepareTerminalPromptContext({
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
            (await teamAgents(input.root)).map(({ agentId, displayName }) => [
              agentId,
              displayName,
            ]),
          ),
        ownerDelegate: (agentId) => readOwnerDelegate(input.root, agentId),
      },
    }),
    agent.then((agentId) =>
      promptKnowledge({
        evidenceRoot: input.root,
        executionRoot: input.executionRoot,
        provider: input.provider,
        providerSessionId: input.providerSessionId,
        agentId,
        ...(input.transcriptPath === undefined ? {} : { transcriptPath: input.transcriptPath }),
        opened,
        deadline: input.deadlineMs,
        now: new Date(input.occurredAt),
      }),
    ),
    // ADR-0693: an agent's prompt recalls its own entries by the anchors and subjects it names.
    withinTerminalDeadline(input.deadlineMs, "prompt_memory", async () =>
      deliverPromptMemory({
        evidenceRoot: input.root,
        executionRoot: input.executionRoot,
        provider: input.provider,
        providerSessionId: input.providerSessionId,
        agentId: await agent,
        prompt: input.prompt,
        characterLimit: KNOWLEDGE_ACTION_CHARACTERS,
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
  // After the rest, so a prompt whose context fails never counts as having shown a proposal.
  const proposals = await proposalContextAtPrompt({
    evidenceRoot: input.root,
    executionRoot: input.executionRoot,
    provider: input.provider,
    providerSessionId: input.providerSessionId,
    now: new Date(input.occurredAt),
    deadline: input.deadlineMs,
  });
  const outgrown = await outgrownCommandLines(input, input.environment);
  const told = [knowledge, memory, oldMessages?.text ?? null, outgrown?.text ?? null];
  const extra = [...told, proposals.text].filter((part): part is string => part !== null);
  const kept = {
    ...assembled,
    sessionAgentId: await agent,
    ...(knowledgeSeqAtPrompt === undefined ? {} : { knowledgeSeqAtPrompt }),
  };
  return extra.length === 0
    ? kept
    : {
        ...kept,
        additionalContext: [assembled.additionalContext, ...extra].join("\n\n"),
        ...(oldMessages === null ? {} : { oldMessages }),
        contextShown: async () => {
          await outgrown?.shown();
          await proposals.shown();
        },
      };
}

export async function prepareAndRecordTerminalPrompt({
  root,
  executionRoot = root,
  prompt,
  providerSessionId,
  transcriptPath,
  provider,
  observationId,
  workspaceBinding,
  timing,
  coordinates,
  contractId,
  occurredAt,
  deadlineMs,
  everyReply,
  environment,
  deliver,
}: {
  /** The repository the turn's evidence, queues, and shared state belong to. */
  root: string;
  /** The checkout the session works in; a linked worktree differs from `root`. */
  executionRoot?: string;
  prompt: string;
  providerSessionId: string;
  transcriptPath?: string | undefined;
  provider: TerminalIntegrationProvider;
  observationId: string;
  workspaceBinding: TerminalWorkspaceBinding | null;
  timing: TerminalStageObservationPort;
  coordinates: UnmanagedTerminalCoordinates;
  contractId: "lervo_terminal_hooks_v1" | "lervo_terminal_hooks_v2";
  occurredAt: string;
  deadlineMs: number;
  /** What ends every prompt in this checkout, being read since the prompt arrived. */
  everyReply: Promise<LoadedEveryReplyEnding | null>;
  /** The hook process's: it locates the launch records, never names the agent (ADR-0693). */
  environment: NodeJS.ProcessEnv;
  /** ADR-0636: receives the prepared context before it is recorded, when the caller can deliver it. */
  deliver?: (additionalContext: string) => void;
}): Promise<string> {
  // ADR-0542: record only the transcript position; the resident reads the turn later.
  const transcript = await terminalTranscriptPosition(provider, transcriptPath);
  const transcriptAbsent =
    transcript === null ? await absentTerminalTranscript(provider, transcriptPath) : null;
  const transcriptLength =
    transcriptPath === undefined ? 0 : await transcriptLengthBefore(transcriptPath);
  const context = await endedPromptContext(
    { root, everyReply, now: new Date(occurredAt) },
    () =>
      promptContextWithKnowledge({
        root,
        executionRoot,
        prompt,
        provider,
        providerSessionId,
        workspaceBinding,
        timing,
        observationId,
        environment,
        transcriptPath,
        deadlineMs,
        occurredAt,
      }),
    timing,
  );
  // Before the answer: a call of this turn may run as soon as the prompt is delivered.
  await setReachedCheckoutsAside(root, coordinates.providerSessionDigest, new Date(occurredAt));
  deliver?.(context.additionalContext);
  // A served prompt is shown now; any other only once every step below has succeeded.
  if (deliver !== undefined) await context.contextShown?.();
  const observationEventId = newTerminalIdentifier("evt");
  const observationStorage = await timing.measure("event_commit", () => openProjectStorage(root));
  try {
    await timing.measure("event_commit", async () => {
      await recordPreparedTerminalContext({
        root,
        executionRoot,
        provider,
        coordinates,
        observationId,
        context,
        workspaceBinding,
        occurredAt,
        eventId: observationEventId,
        storage: observationStorage,
        transcript,
        transcriptAbsent,
        providerSessionId,
      });
      await writeTerminalActivationReceipt(root, {
        schemaVersion: 1,
        contractId,
        provider,
        hookEvent: "UserPromptSubmit",
        result: "context_prepared",
        occurredAt,
        queryDigest: sha256(prompt),
        queryProjectionReceiptId: context.grounding.queryProjectionReceipt.receiptId,
        sourceSnapshotId: context.sourceSnapshotId,
        preparationQuality: context.preparationQuality,
        recommendationCount: context.recommendationCount,
        loadedDocumentCount: context.documents.length,
        contextHash: sha256(context.additionalContext),
        repositoryRevision: context.repositoryRevision,
        observationEventId,
      });
    });
    // A text in a terminal is counted and read for no rule (ADR-0700). A count that cannot be kept
    // never blocks or delays the prompt.
    await timing.measure("event_commit", () =>
      countTerminalText({
        root,
        provider,
        providerSessionId,
        workspaceBinding,
        now: new Date(occurredAt),
      }),
    );
    await recordTerminalStageObservation({
      root,
      coordinates,
      observationId,
      hookEvent: "UserPromptSubmit",
      timing,
      outcome: "completed",
      policyVersion: TERMINAL_OBSERVATION_POLICY_VERSION,
      storage: observationStorage,
    });
  } finally {
    await withinTerminalDeadline(deadlineMs, "observation_close", () => observationStorage.close());
  }
  // ADR-0548 and ADR-0549: in its own process, only a context that every step above prepared
  // successfully is the one the provider receives, so delivery is recorded last. A served prompt
  // already delivered it (ADR-0636). A failure loses only these observations.
  if (deliver === undefined) await context.contextShown?.();
  await recordPromptContextShown(context, {
    root,
    provider,
    providerSessionId,
    occurredAt,
    environment,
    transcript:
      transcriptPath === undefined ? null : { path: transcriptPath, offset: transcriptLength },
  });
  // A turn this prompt replaced without a Stop, or one an earlier worker never settled.
  await launchTerminalTurnSettlements(root, executionRoot ?? root).catch(() => false);
  return context.additionalContext;
}

/** Marks what the delivered context showed, so a later prompt does not show it again. */
async function recordPromptContextShown(
  context: Awaited<ReturnType<typeof endedPromptContext>>,
  {
    root,
    provider,
    providerSessionId,
    occurredAt,
    environment,
    transcript,
  }: {
    root: string;
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
    occurredAt: string;
    environment: NodeJS.ProcessEnv;
    /** The session's transcript and its size before the answer. */
    transcript: { path: string; offset: number } | null;
  },
): Promise<void> {
  const governance = context.governance;
  if (governance !== undefined && context.additionalContext.includes(governance.line))
    await markTurnGovernanceShown(root, governance.session, governance.pendingAt, occurredAt).catch(
      () => undefined,
    );
  const unlinked = context.unlinkedDocuments;
  if (unlinked !== undefined && context.additionalContext.includes(unlinked.line))
    // Unmarked, the line comes again with the next prompt, which marks it. A store that stays
    // unreadable is repository health's to report.
    await markUnlinkedTold(root, unlinked, occurredAt).catch(() => undefined);
  await promptOldMessagesShown(context.oldMessages, occurredAt, environment).catch(() => undefined);
  const learned = context.learnedNotice;
  if (learned !== undefined && context.additionalContext.includes(learned.line))
    await writeLearnedNoticeCursor(root, learned, occurredAt).catch(() => undefined);
  await recordPromptRuleForms({
    evidenceRoot: root,
    provider,
    providerSessionId,
    agentId: context.sessionAgentId ?? null,
    ending: context.everyReply ?? null,
    occurredAt,
    transcript,
  }).catch(() => undefined);
}

/**
 * The prompt's context as `assemble` prepares it, then the bootstrap notice, then the rules for
 * every reply at its end, after all other Lervo context (ADR-0728). The hook reads the rules beside
 * its other steps, so they add no wait of their own.
 */
async function endedPromptContext(
  input: { root: string; everyReply: Promise<LoadedEveryReplyEnding | null>; now: Date },
  assemble: () => Promise<PreparedTerminalPromptContext>,
  timing: TerminalStageObservationPort,
): Promise<PreparedTerminalPromptContext> {
  const prepared = await timing.measure("context_assembly", assemble);
  // A fresh clone has no generated knowledge; say so instead of implying no matches.
  const bootstrapNotice = await terminalKnowledgeBootstrapNotice({
    root: input.root,
    hookRuntime: process.env.LERVO_TERMINAL_HOOK_RUNTIME,
    now: input.now,
  }).catch(() => null);
  const noticed =
    bootstrapNotice === null
      ? prepared.additionalContext
      : `${prepared.additionalContext}\n${bootstrapNotice}`;
  const everyReply = await everyReplyEndingInTime(input.everyReply);
  return {
    ...prepared,
    additionalContext: endedWithEveryReplyRules(noticed, everyReply),
    ...(everyReply === null ? {} : { everyReply }),
  };
}
