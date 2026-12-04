export interface NodeRuntimeOpenPorts {
  knowledgeWorkerEntry?: string;
  runtimeConfigPath?: string;
  runtimeConfigDigest?: string;
  /** Where the Node registry is read for the reader identity label; tests replace it. */
  nodeFleetRegistryPath?: string;
}
