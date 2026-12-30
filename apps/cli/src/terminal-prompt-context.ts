import type { OperatingAttentionReportV1 } from "@lervo/application-contract";
import type { ContextQualityPreparationResult } from "@lervo/repository-context";
import type {
  DocumentUnlinkedLine,
  KnowledgeQueryHit,
  TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import type { ContextPreparationReport } from "@lervo/schemas";
import type { SearchQueryProjectionReceipt } from "@lervo/search";

import type { ShownOldMessages } from "./old-room-messages.js";
import { prepareCompactTerminalPromptContext } from "./terminal-compact-context.js";
import type { TerminalWorkSession } from "./terminal-work-context.js";
import { terminalDeclarationInstruction } from "./terminal-declaration-instruction.js";
import type { LearnedNoticeShown } from "./learned-notice-state.js";
import type { LoadedEveryReplyEnding } from "./terminal-every-reply-rules.js";
import type { PreparedRepositoryCoordinates } from "./terminal-prepared-snapshot.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";
import type { TerminalWorkspaceBinding } from "./terminal-workspace-lifecycle.js";

export interface PreparedTerminalDocument {
  conceptId: string;
  path: string;
  contentHash: string;
  scope: "full" | "prefix";
  deliveredByteCount: number;
  assurance: KnowledgeQueryHit["assurance"];
  freshness: KnowledgeQueryHit["freshness"];
}

export interface PreparedTerminalPromptContext extends PreparedRepositoryCoordinates {
  /** Marks the rules and memory the context carries as delivered; called as its answer goes out. */
  markDelivered?: () => Promise<void>;
  /** Records the proposals the context shows; called once it was really shown. */
  contextShown?: () => Promise<void>;
  preparationQuality: ContextPreparationReport;
  quality?: ContextQualityPreparationResult;
  additionalContext: string;
  sourceSnapshotId: string;
  recommendationCount: number;
  documents: PreparedTerminalDocument[];
  selectedPointers?: {
    path: string;
    contentHash: string;
    kind: "skill" | "decision" | "instruction";
  }[];
  workstream: {
    workstreamId: string;
    revision: number;
    snapshotHash: string;
    scope: "full" | "prefix";
    deliveredByteCount: number;
    context: string;
  } | null;
  attention: OperatingAttentionReportV1;
  /** ADR-0549 learned notice placed in this turn, recorded as shown after the turn is prepared. */
  learnedNotice?: LearnedNoticeShown & { line: string };
  /** ADR-0716 line of how the session's last turn changed the summary set; its newest set holds it. */
  summaryChange?: string;
  /** ADR-1088 documents the session's last turn left unlinked, told once this turn is delivered. */
  unlinkedDocuments?: DocumentUnlinkedLine;
  /** ADR-0716 line that what the session's turns left open could not be read. */
  turnEndUnread?: string;
  /** ADR-0700 held messages placed in this turn, marked as shown after the turn is prepared. */
  oldMessages?: ShownOldMessages;
  /**
   * The knowledge store's last event sequence when the prompt came, kept on the open turn so the
   * agent memory cycle reads only the deliveries after it (pli_0411f564).
   */
  knowledgeSeqAtPrompt?: number;
  /** The session's agent as its launch record names it, or null (ADR-0693). */
  sessionAgentId?: string | null;
  /** The rules for every reply that end the context, recorded with their forms (ADR-0853). */
  everyReply?: LoadedEveryReplyEnding;
  /** ADR-0552 check line about the previous turn's unconsulted governing canon. */
  governance?: { session: string; pendingAt: string; line: string };
  grounding: {
    requestDigest: string;
    queryDigest: string;
    status: "ready" | "clarify" | "abstain" | "approval_required";
    workflowId: string | null;
    sourceClasses: string[];
    subjectIds: string[];
    retrievalQueries: string[];
    providerIds: string[];
    reasons: string[];
    queryProjectionReceipt: SearchQueryProjectionReceipt;
  };
  durableInstruction: {
    status: "ignored" | "workstream" | "current" | "pending" | "applied" | "blocked";
    ruleId: string | null;
    targetPath: string | null;
    reasonIds: string[];
  };
  selection: {
    disposition: "query_projection_missing" | "no_candidates" | "selected";
    selectedCount: number;
  };
}

/**
 * The context a prompt receives. Every prompt takes compact context (ADR-0451, ADR-0634): the
 * continuation headline, owner rules, attention, plan lines, and exact pointers. Documents come on
 * demand through `lervo knowledge query`, never through a per-prompt retrieval.
 */
export async function prepareTerminalPromptContext(input: {
  root: string;
  /** The checkout whose files the context describes; defaults to `root`. */
  executionRoot?: string;
  prompt: string;
  provider: TerminalIntegrationProvider;
  observationId: string;
  workspaceBinding: TerminalWorkspaceBinding | null;
  timing: TerminalStageObservationPort;
  workSession?: TerminalWorkSession;
  /** The provider session, whose earlier turn's open freshness suspicions this turn is told. */
  providerSessionId?: string;
  /** False for a context no prompt asked for, such as the server's warming. Defaults to true. */
  recordQuality?: boolean;
}): Promise<PreparedTerminalPromptContext> {
  return prepareCompactTerminalPromptContext({
    ...input,
    declarationInstruction: terminalDeclarationInstruction(input.provider, input.observationId),
  });
}
