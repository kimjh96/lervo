import type { ProviderAdapter, ProviderFailureDiagnostic } from "@lervo/adapter-contract";
import type { ContextArtifactPort, ResolvedWritingPolicy } from "@lervo/context-delivery";
import type {
  ManagedProjectVerification,
  ManagedProviderResultArtifact,
} from "@lervo/execution-contract";
import type {
  AdapterCapabilityActivationRequest,
  ManagedRunApprovalAuthorization,
  VerificationSuite,
  WorkCausalityRecordedEventPayload,
} from "@lervo/schemas";

import type { ManagedProviderRunDeadlines } from "./provider-run-deadline.js";
import type { ManagedProviderRunPhase } from "./provider-run-phase.js";
import type { ManagedStageTimingOptions } from "./stage-observation.js";
import type { ManagedProviderInteractionLimits } from "./provider-interaction-limits.js";
import type { ManagedContextRunOptions, ManagedPrepareContextInput } from "./types.js";
import type {
  CaptureRepositorySnapshot,
  RepositorySnapshot,
  RepositorySnapshotPolicy,
} from "./repository-snapshot.js";

export type {
  ManagedProjectVerification,
  ManagedProviderResultArtifact,
  ManagedProviderRunResult,
  ManagedVerificationResultArtifact,
} from "@lervo/execution-contract";

export type ManagedProviderRunFailureCode =
  | "cancelled"
  | "approval_required"
  | "capability_activation_failed"
  | "artifact_storage_failed"
  | "context_injection_failed"
  | "context_preparation_failed"
  | "contract_validation_failed"
  | "provider_start_failed"
  | "provider_stop_failed"
  | "provider_stream_failed"
  | "provider_turn_failed"
  | "provider_capacity_unavailable"
  | "provider_usage_limited"
  | "provider_model_unavailable"
  | "provider_tool_limit_exceeded"
  | "provider_command_limit_exceeded"
  | "provider_token_limit_exceeded"
  | "provider_write_failed"
  | "provider_result_failed"
  | "repository_snapshot_failed"
  | "verification_failed"
  | "telemetry_recording_failed"
  | "unmanaged_change_detected";

export class ManagedProviderRunError extends Error {
  readonly paths: readonly string[];
  readonly relatedFailures: ReadonlyArray<{
    code: ManagedProviderRunFailureCode;
    phase: ManagedProviderRunPhase;
    retryable: boolean;
    providerDiagnostic?: ProviderFailureDiagnostic;
    providerTurnFailureCode?: string;
  }>;
  readonly originPhase: ManagedProviderRunPhase | undefined;
  /** The adapter's own bounded turn failure code when it maps to no contract code. */
  readonly providerTurnFailureCode: string | undefined;

  constructor(
    readonly code: ManagedProviderRunFailureCode,
    message: string,
    options?: ErrorOptions & {
      paths?: readonly string[];
      relatedFailures?: ReadonlyArray<{
        code: ManagedProviderRunFailureCode;
        phase: ManagedProviderRunPhase;
        retryable: boolean;
        providerDiagnostic?: ProviderFailureDiagnostic;
        providerTurnFailureCode?: string;
      }>;
      originPhase?: ManagedProviderRunPhase;
      providerTurnFailureCode?: string;
    },
  ) {
    super(message, options);
    this.name = "ManagedProviderRunError";
    this.paths = options?.paths === undefined ? [] : [...options.paths];
    this.relatedFailures =
      options?.relatedFailures === undefined ? [] : structuredClone(options.relatedFailures);
    this.originPhase = options?.originPhase;
    this.providerTurnFailureCode = options?.providerTurnFailureCode;
  }
}

export interface ManagedProviderRunOptions extends ManagedContextRunOptions {
  adapter: ProviderAdapter;
  artifactStore: ContextArtifactPort;
  captureSnapshot?: CaptureRepositorySnapshot;
  snapshotPolicy?: RepositorySnapshotPolicy;
  deadlines?: Partial<ManagedProviderRunDeadlines>;
  maximumProviderSignals?: number;
  providerInteractionLimits?: ManagedProviderInteractionLimits;
  now?: () => Date;
  projectVerifier?: ManagedProjectVerifier;
  stageTiming?: ManagedStageTimingOptions;
}

export interface ManagedProviderRunInput {
  /** Structured machine results project citations from decoded string values. */
  resultFormat?: "markdown" | "json";
  /** Exact role inputs prepared by the host; binding proves neither context injection nor use. */
  roleInput?: { contractId: string; roleContractHash: string; inputArtifactHash: string };
  /** Narrows an otherwise write-capable role for an observation-only owner turn. */
  executionMode?: "read_only";
  repositoryRoot: string;
  /** Explicit governance source; execution, snapshots and verification remain in repositoryRoot. */
  contextRepositoryRoot?: string;
  requestDigest: string;
  risk: string;
  instructions: string;
  /**
   * ADR-0608: the parts of `instructions` Lervo did not write: the owner's task, role and skill
   * text, and repository or conversation data. Everything else is checked as Lervo's own words.
   */
  untrustedInstructions?: readonly string[];
  targetTurnId: string;
  context: Omit<
    ManagedPrepareContextInput,
    "repositoryRoot" | "writeRepositoryRoot" | "sourceRevision" | "recordedAt"
  >;
  writingPolicy: ResolvedWritingPolicy | null;
  resolvedSkills: readonly ManagedResolvedSkill[];
  /**
   * Whether the resolved skills' verified bodies are in this run's instructions. Only then may the
   * run claim `skill.invoked` and `skill.completed`; a resolution-only host records
   * `skill.resolved` alone (ADR-0156). Absent means resolution only, so no caller can claim
   * an invocation by omission.
   */
  skillDelivery?: "instructions_injected" | "resolution_only";
  resolvedCapabilities?: readonly ManagedResolvedCapability[];
  capabilityRecommendations?: readonly ManagedCapabilityRecommendation[];
  capabilityActivations?: readonly AdapterCapabilityActivationRequest[];
  verificationSuites?: readonly VerificationSuite[];
  signal?: AbortSignal;
  createEnvelopeId?: () => string;
  createEvidenceReceiptId?: () => string;
  createTargetTurnId?: () => string;
  approvalAuthorization?: ManagedRunApprovalAuthorization;
  workCausality?: ManagedWorkCausalityInput;
}

export type ManagedWorkRelationship = WorkCausalityRecordedEventPayload["relationship"];

export type ManagedWorkCausalityInput =
  | {
      relationship: "root";
      workstreamId?: string | null;
      assignmentId?: string | null;
      agentId?: string | null;
    }
  | {
      relationship: Exclude<ManagedWorkRelationship, "root" | "retry">;
      workId: string;
      parentRunId: string;
      attemptOrdinal?: number;
      workstreamId?: string | null;
      assignmentId?: string | null;
      agentId?: string | null;
    }
  | {
      relationship: "retry";
      workId: string;
      parentRunId: string;
      retryOfRunId: string;
      attemptOrdinal: number;
      workstreamId?: string | null;
      assignmentId?: string | null;
      agentId?: string | null;
    };

export interface ManagedResolvedCapability {
  capabilityId: string;
  capabilityKind: "skill" | "mcp_server" | "provider_plugin" | "bundle";
  version: string;
  contentHash: string;
  sourceKind: "project" | "user";
  selectionReason: "explicit" | "role_default" | "natural_language" | "dependency";
}

export interface ManagedCapabilityRecommendation {
  capabilityId: string;
  capabilityKind: "skill" | "mcp_server" | "provider_plugin" | "bundle";
  version: string;
  contentHash: string;
  score: number;
  reasonCodes: readonly string[];
}

export interface ManagedResolvedSkill {
  skillId: string;
  version: string;
  contentHash: string;
  sourceKind: "project" | "user";
  trustStatus: "untrusted" | "reviewed" | "verified";
}

export interface ManagedProjectVerifier {
  verify(input: {
    suite: VerificationSuite;
    repositoryRoot: string;
    repositoryRevision: string;
    /** Git's entry in the capture that gave the revision, which does not hold it. */
    gitEntry: RepositorySnapshot["gitEntry"];
    producedArtifact?: ManagedProviderResultArtifact;
    signal?: AbortSignal;
  }): Promise<ManagedProjectVerification>;
}
