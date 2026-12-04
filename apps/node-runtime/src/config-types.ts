import type { NodeSupervisionStartupConfiguration } from "./supervision-startup-config.js";

export interface NodeRuntimeConfig {
  schemaVersion: 1;
  repositoryRoot: string;
  repositoryReplica?: {
    required: true;
    maximumStalenessMs: number;
    waitTimeoutMs: number;
    pollIntervalMs: number;
  };
  outcomeSupervision?: NodeSupervisionStartupConfiguration;
}
