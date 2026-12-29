import type {
  NoCapabilityJsonInvocationStrategy,
  NoCapabilityJsonProvider,
  NoCapabilityJsonReasoningEffort,
  NoCapabilityJsonUsage,
} from "@lervo/adapter-contract";
import type { ProviderJsonRequest } from "@lervo/repository-knowledge";

export type { ProviderJsonRequest };

/** Capability counters a no-capability provider run must report as zero. */
export interface NoCapabilityTelemetry {
  filesystemReads: number;
  filesystemWrites: number;
  shellProcesses: number;
  networkRequests: number;
  externalActions: number;
  toolCalls: number;
  complete: true;
}

export interface CreateProcessProviderOptions {
  /** The provider adapter's translation of a run; composition chooses it, never this package. */
  strategy: NoCapabilityJsonInvocationStrategy;
  executable?: string;
  environment?: NodeJS.ProcessEnv;
  /** Identifies what can shape an answer, so a stored one is reused only for the same author. */
  answerHash?: string;
  beforeCall?: () => Promise<void>;
  onCall?: () => Promise<void>;
  model?: string;
  /** ADR-0612: the role's effort; the JSON runner otherwise uses `low`, as before. */
  reasoningEffort?: NoCapabilityJsonReasoningEffort;
  systemPrompt?: string;
  /** What many calls with this system prompt send alike, kept where the provider caches it. */
  sharedContext?: string;
  timeoutMs?: number;
}

/** Who answered one call, as far as its run told; what it did not tell is empty or null. */
export interface ProviderJsonAnswerSource {
  provider: NoCapabilityJsonProvider;
  /** The model IDs the run's output names; empty when it names none. */
  models: string[];
  /** What the provider CLI answered to `--version` before the call. */
  cliVersion: string | null;
}

export interface NoCapabilityProviderJsonRunner {
  provider: NoCapabilityJsonProvider;
  resolve(input: ProviderJsonRequest, signal?: AbortSignal): Promise<unknown>;
  resolveObserved?(
    input: ProviderJsonRequest,
    signal?: AbortSignal,
  ): Promise<{
    value: unknown;
    usage: ProviderJsonUsage | null;
    /** Absent from a runner that does not observe who answered. */
    source?: ProviderJsonAnswerSource;
  }>;
}

export type ProviderJsonUsage = NoCapabilityJsonUsage;
