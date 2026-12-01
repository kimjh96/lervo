// ADR-0693: the public surface of agent memory in the knowledge store. Implementation stays in
// the agent-memory-* modules; this facade only names what callers outside the package use.
export {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type AgentMemoryErrorCode,
  type AgentMemoryEvidenceCheck,
  type AgentMemoryEvidenceVerdict,
  type AgentMemoryRecordResult,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
export {
  createAgentMemoryEvidenceCheck,
  type AgentMemoryEvidenceOptions,
} from "./agent-memory-evidence.js";
export {
  agentMemoryAnchorOf,
  agentMemoryEvidenceOf,
  originGitHubRepository,
  resolveAgentMemoryRefs,
  type ResolvedAgentMemoryRef,
} from "./agent-memory-refs.js";
export {
  AGENT_MEMORY_QUEUE,
  enqueueAgentMemoryTurn,
  listAgentMemoryTurns,
  type AgentMemoryHoldReason,
  type QueuedAgentMemoryTurn,
} from "./agent-memory-queue.js";
export { runAgentMemoryCycle, type AgentMemoryCycleResult } from "./agent-memory-capture.js";
