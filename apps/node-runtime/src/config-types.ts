import type { NodeSupervisionStartupConfiguration } from "./supervision-startup-config.js";

export type NodeRepositoryWorkExecutionProfile = "routine" | "reasoning" | "review";
export type NodeRepositoryWorkReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max";
export interface NodeRepositoryWorkExecutionRoute {
  model?: string;
  reasoningEffort: NodeRepositoryWorkReasoningEffort;
  timeoutMs?: number;
}
export interface NodeRepositoryWorkExecutionProfilePolicy {
  preferredProvider: "codex" | "claude";
  providers: Partial<Record<"codex" | "claude", NodeRepositoryWorkExecutionRoute>>;
}
export interface NodeRuntimeConfig {
  schemaVersion: 1;
  repositoryRoot: string;
  hub: {
    baseUrl: string;
    bearerTokenFile: string;
    destinationId: string;
    hubIdentityHash: string;
  };
  sync: {
    workerId: string;
    idlePollIntervalMs?: number;
    leaseDurationMs?: number;
    retryDelayMs?: number;
    batchLimit?: number;
    requestTimeoutMs?: number;
    maxRequestBytes?: number;
    maxResponseBytes?: number;
  };
  workspaceCoordination?: {
    mode: "hub_coordinated";
    nodeId: string;
  };
  repositoryReplica?: {
    required: true;
    maximumStalenessMs: number;
    waitTimeoutMs: number;
    pollIntervalMs: number;
  };
  outcomeSupervision?: NodeSupervisionStartupConfiguration;
  remoteCommands?: {
    nodeId: string;
    trustFile?: string;
    commandKeys?: Array<{
      keyId: string;
      publicKeyFile: string;
    }>;
    policyKeys?: Array<{
      keyId: string;
      publicKeyFile: string;
      purposes: Array<"snapshot" | "approval" | "revocation">;
    }>;
    providerHost?: {
      providers: Array<"codex" | "claude">;
      roles: string[];
      developerSkills: string[];
      executables?: Partial<Record<"codex" | "claude", string>>;
      models?: Partial<Record<"codex" | "claude", string>>;
      reasoningEfforts?: Partial<Record<"codex" | "claude", NodeRepositoryWorkReasoningEffort>>;
      executionProfiles?: Record<
        NodeRepositoryWorkExecutionProfile,
        NodeRepositoryWorkExecutionProfilePolicy
      >;
    };
    idlePollIntervalMs?: number;
    leaseDurationMs?: number;
    retryDelayMs?: number;
    limit?: number;
    requestTimeoutMs?: number;
    maxResponseBytes?: number;
    maxLifetimeMs?: number;
    clockSkewMs?: number;
  };
}
