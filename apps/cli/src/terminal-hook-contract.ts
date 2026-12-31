import type { KnowledgeSessionStartSource } from "@lervo/adapter-contract";
import type { ContextPreparationReport } from "@lervo/schemas";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import type { FailureIdentity } from "./work-save-failures.js";
import type {
  TerminalWorkspaceBinding,
  TerminalWorkspaceInspection,
} from "./terminal-workspace-lifecycle.js";

export type TerminalHookEvent = "UserPromptSubmit" | "Stop";

export interface ParsedTerminalHookInput {
  event: TerminalHookEvent;
  providerSessionId: string;
  providerTurnId: string | null;
  stopHookActive: boolean;
  prompt?: string;
  lastAssistantMessage?: string | null;
  transcriptPath?: string;
}

/**
 * A provider `PreToolUse` from a hosted session's claim handler (Lervo ADE coordination): a tool
 * call about to run, read only for the paths it writes.
 */
export interface ParsedPreToolUseInput {
  event: "PreToolUse";
  providerSessionId: string;
  toolName: string;
  toolInput: unknown;
  toolUseId: string | null;
  /** The session's working directory when the call was made. */
  workingDirectory: string | null;
  /** The provider transcript, where the delivered context is later observed (ADR-0687). */
  transcriptPath?: string;
  /** The session's permission mode, as the provider names it, when the hook input carries one. */
  permissionMode?: string;
  /**
   * The subagent that made the call, when the session's own agent did not: its words and context
   * are its own, so what the hook adds there is not seen by the session's agent.
   */
  subagentId?: string;
  /** The settings that ran this hook also run the batch hook (`BATCH_HOOK_VARIABLE`, ADR-1075). */
  batchHookRegistered?: true;
}

/**
 * A provider `PostToolBatch` (ADR-1075): every tool call of one reply ended, refused ones too, and
 * the model is about to go on. The calls and their results are not kept.
 */
export interface ParsedPostToolBatchInput {
  event: "PostToolBatch";
  providerSessionId: string;
  /** The session's working directory when the calls ended. */
  workingDirectory: string | null;
}

/**
 * A provider `PostToolUse` or `PostToolUseFailure` from the retired observation handler
 * (ADR-0700): a tool call that ended, answered with nothing.
 */
export interface ParsedPostToolUseInput {
  event: "PostToolUse";
  /** The call failed (`PostToolUseFailure`): its end only closes what its start recorded. */
  failed: boolean;
  providerSessionId: string;
  toolName: string;
  toolInput: unknown;
  /** The provider's tool call, so its end closes what its start recorded. */
  toolUseId: string | null;
  /** The session's working directory when the call was made. */
  workingDirectory: string | null;
}

/**
 * A provider `SessionStart` (ADR-0562 section 4): a session started, resumed, cleared, or
 * compacted. It carries no prompt or turn, and it answers with the epoch's base block.
 */
export interface ParsedSessionStartInput {
  event: "SessionStart";
  providerSessionId: string;
  source: KnowledgeSessionStartSource;
  /** The subagent the start runs inside, whose context is not the session's (ADR-0941). */
  subagentId?: string;
  /** The provider transcript, whose size marks where this start's base block will appear. */
  transcriptPath?: string;
}

/**
 * A provider `PreCompact` (ADR-0726 decision 0): the session's context is about to be compacted.
 * Lervo writes where the session stands, so the compacted session can pick it up.
 */
export interface ParsedPreCompactInput {
  event: "PreCompact";
  providerSessionId: string;
  trigger: "manual" | "auto";
  /** The subagent whose context is compacted, when it is not the session's own (ADR-0941). */
  subagentId?: string;
  transcriptPath?: string;
}

export interface UnmanagedTerminalCoordinates {
  runId: string;
  sessionId: string;
  providerSessionDigest: string;
  providerTurnDigest: string | null;
}

export interface PreparedTerminalTurnExpectation {
  contextEventId: string;
  observationId: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  /** When set, the workspace check uses it instead of `providerSessionId`, which a settlement lacks. */
  providerSessionDigest?: string;
  workstreamId: string | null;
  revision: number | null;
  repositoryRevision: string;
  preparedAt: string;
  workspaceBinding: TerminalWorkspaceBinding | null;
  /**
   * ADR-0669: the turn's record, when it was already recorded as ended without a Stop or as
   * expired. A Stop that arrives after it inspects and gates as usual but records no second turn.
   */
  settledTurnEventId?: string;
}

export interface TerminalActivationReceipt {
  schemaVersion: 1;
  contractId: "lervo_terminal_hooks_v1" | "lervo_terminal_hooks_v2";
  provider: TerminalIntegrationProvider;
  hookEvent: TerminalHookEvent;
  result: "context_prepared" | "completion_allowed" | "completion_blocked";
  occurredAt: string;
  queryDigest?: string;
  queryProjectionReceiptId?: string;
  sourceSnapshotId?: string;
  preparationQuality?: ContextPreparationReport;
  recommendationCount?: number;
  loadedDocumentCount?: number;
  contextHash?: string;
  repositoryRevision?: string;
  observationEventId?: string;
  referenceCount?: number;
  selectedCount?: number;
  pathMentionCount?: number;
}

export interface TerminalRuntimeActivation {
  status: "observed" | "partial" | "not_observed";
  evidenceMeaning: "hook_endpoint_observed_not_provider_authorship";
  observations: Array<{
    provider: TerminalIntegrationProvider;
    hookEvent: TerminalHookEvent;
    status: "observed" | "not_observed";
    occurredAt: string | null;
  }>;
}

export interface TerminalActivationReadiness {
  status: "ready" | "action_required";
  actions: Array<{
    provider: TerminalIntegrationProvider;
    code: "codex_hook_review_or_activation_required" | "claude_hook_activation_required";
    instruction: string;
  }>;
}

export interface TerminalLifecycleInspection {
  schemaVersion: 1;
  status: "current" | "action_required";
  repositoryRoot: string;
  /** `cause` is the identity of the error that kept an inspection from finishing (ADR-1012). */
  issues: Array<{ code: string; command: string; detail?: string; cause?: FailureIdentity }>;
  /** Agent-owned document drift attention (ADR-0464); excluded from `status`. */
  knowledgeAdvisories?: Array<{ code: string; command: string; detail?: string }>;
  /**
   * The knowledge lifecycle was recorded earlier, not inspected now (ADR-0923). `current` tells
   * whether it describes this revision.
   */
  knowledgeRecorded?: { current: boolean; at: Date };
  /** Host service attention, such as an unreachable user manager (ADR-0573); excluded from `status`. */
  serviceAdvisories?: Array<{ code: string; command: string; detail?: string }>;
  activation: TerminalActivationReceipt[];
  runtimeActivation: TerminalRuntimeActivation;
  activationReadiness: TerminalActivationReadiness;
  repositoryChange: {
    beforeRevision: string;
    afterRevision: string;
    changed: boolean;
  };
  workspace: TerminalWorkspaceInspection | null;
}
