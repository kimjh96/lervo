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
  resolveAgentMemoryWait,
  type ResolvedAgentMemoryRef,
} from "./agent-memory-refs.js";
export {
  AGENT_MEMORY_QUEUE,
  enqueueAgentMemoryTurn,
  listAgentMemoryTurns,
  type AgentMemoryHoldReason,
  type QueuedAgentMemoryTurn,
} from "./agent-memory-queue.js";
export type { AgentMemoryCycleResult } from "./agent-memory-capture.js";
export {
  agentMemoryAnchorStates,
  anchorView,
  cacheAgentMemoryAnchorStates,
} from "./agent-memory-anchors.js";
export { recallAgentMemory, type RecalledAgentMemory } from "./agent-memory-recall.js";
export { measureAgentMemoryUse, type AgentMemoryUse } from "./agent-memory-use.js";
export {
  agentMemoryCanonUnchecked,
  type AgentMemoryCanonUnchecked,
} from "./agent-memory-canon-state.js";
export { agentMemoryOffered } from "./agent-memory-offers.js";
export {
  checkCommitmentGate,
  type CommitmentGateCheck,
  type CommitmentGateInput,
  type GateCommitment,
  type UncheckedWait,
} from "./agent-commitment-gate.js";
export {
  commitmentWaitOutcome,
  type AnswerDelivered,
  type CommitmentWaitInput,
  type CommitmentWaitOutcome,
} from "./agent-commitment-wait.js";
// Session start's wait labels, from the same wait function.
export {
  commitmentWaitCheck,
  commitmentWaitChecks,
  type CommitmentWaitCheck,
  type CommitmentWaitChecksInput,
} from "./commitment-wait-checks.js";
// The wake of a captured commitment's holder (ADR-0696): which commitments wake, once per version.
export {
  CAPTURED_WAKE_WINDOW_MS,
  capturedWakes,
  wakeKey,
  type CapturedCommitment,
  type CapturedWakeClose,
  type CapturedWakes,
  type WokenCommitmentRecord,
} from "./captured-commitment-wake.js";
