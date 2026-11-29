import type {
  AuthenticatedHubTransport,
  OutboundSyncPollingWaitPort,
  SyncCycleResult,
  SyncHttpTransportOptions,
} from "@lervo/sync";

import type { NodeRemoteCommandPorts } from "./control-runtime.js";

export interface NodeRuntimeOpenPorts {
  knowledgeWorkerEntry?: string;
  runtimeConfigPath?: string;
  runtimeConfigDigest?: string;
  createTransport?: (options: SyncHttpTransportOptions) => AuthenticatedHubTransport;
  wait?: OutboundSyncPollingWaitPort;
  nowMilliseconds?: () => number;
  onCycle?: (result: SyncCycleResult) => void | Promise<void>;
  remoteCommands?: NodeRemoteCommandPorts;
}
