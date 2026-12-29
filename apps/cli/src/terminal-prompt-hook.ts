import { openProjectStorage } from "@lervo/project-storage";
import {
  absentTerminalTranscript,
  terminalTranscriptPosition,
} from "@lervo/repository-knowledge-runtime";
import { setReachedCheckoutsAside } from "./terminal-turn-reached-checkouts.js";
import { sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { writeTerminalActivationReceipt } from "./terminal-activation-state.js";
import {
  newTerminalIdentifier,
  TERMINAL_OBSERVATION_POLICY_VERSION,
} from "./terminal-event-coordinates.js";
import { countTerminalText } from "./terminal-instruction-capture.js";
import { type PreparedTerminalPromptContext } from "./terminal-prompt-context.js";
import { terminalPromptAnswer } from "./terminal-prompt-answer.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { recordTerminalStageObservation } from "./terminal-stage-persistence.js";
import { writeLearnedNoticeCursor } from "./learned-notice-state.js";
import { markUnlinkedTold } from "./terminal-freshness-turn-end.js";
import { markTurnGovernanceShown } from "./turn-governance.js";
import { recordPreparedTerminalContext } from "./terminal-turn-observation.js";
import { launchTerminalTurnSettlements } from "./terminal-turn-settlement-lease.js";
import { type LoadedEveryReplyEnding } from "./terminal-every-reply-rules.js";
import { transcriptLengthBefore } from "./terminal-knowledge-observation-wait.js";
import { recordPromptRuleForms } from "./terminal-prompt-rule-forms.js";
import { promptOldMessagesShown } from "./terminal-old-messages.js";
import type { UnmanagedTerminalCoordinates } from "./terminal-hook-contract.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";
import type { TerminalWorkspaceBinding } from "./terminal-workspace-contract.js";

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
  const context = await terminalPromptAnswer({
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
    everyReply,
  });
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
  context: PreparedTerminalPromptContext,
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
