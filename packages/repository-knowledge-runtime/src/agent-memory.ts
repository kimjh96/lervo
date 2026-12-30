// ADR-0693: the public surface of agent memory in the knowledge store. Implementation stays in
// the agent-memory-* modules; this facade only names what callers outside the package use.
export {
  AgentMemoryError,
  readAgentMemory,
  readAgentMemoryItems,
  recordAgentMemory,
  type AgentMemoryErrorCode,
  type AgentMemoryEvidenceCheck,
  type AgentMemoryEvidenceVerdict,
  type AgentMemoryRecordInput,
  type AgentMemoryRecordResult,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
export {
  findSupersededMemory,
  supersedeAgentMemory,
  type AgentMemorySupersedeOutcome,
} from "./agent-memory-supersede.js";
export { scanGonePaths, type AgentMemoryPathsScan } from "./agent-memory-paths-gone.js";
export { AGENT_MEMORY_UNUSED_SESSIONS, scanUnusedMemory } from "./agent-memory-unused.js";
export { checkMemoryGrowth } from "./agent-memory-growth.js";
export { GROWING_WEEKS } from "./agent-memory-growth-weeks.js";
export {
  AGENT_MEMORY_STEPS,
  readAgentMemoryStepFailures,
  type AgentMemoryStep,
  type AgentMemoryStepFailure,
} from "./agent-memory-step-failures.js";
export {
  createAgentMemoryEvidenceCheck,
  type AgentMemoryEvidenceOptions,
} from "./agent-memory-evidence.js";
export {
  agentMemoryAnchorOf,
  agentMemoryCloseOf,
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
export { keepPushedHeads } from "./agent-memory-pushed-heads.js";
export type { AgentMemoryCanonResult } from "./agent-memory-canon.js";
export type { AgentMemoryGroundResult } from "./agent-memory-ground.js";
export type { AgentMemoryCycleResult } from "./agent-memory-cycle.js";
export {
  recordWorkMemory,
  workMemoryEntries,
  type WorkMemoryAgent,
  type WorkMemoryChange,
} from "./agent-memory-from-work.js";
export {
  agentMemoryAnchorStates,
  anchorView,
  cacheAgentMemoryAnchorStates,
} from "./agent-memory-anchors.js";
export {
  recallAgentMemory,
  type AgentMemoryRecall,
  type RecalledAgentMemory,
} from "./agent-memory-recall.js";
export { measureAgentMemoryUse, type AgentMemoryUse } from "./agent-memory-use.js";
export {
  reportAgentMemory,
  type AgentMemoryReport,
  type ChangedPaths,
  type RepeatedMistakesBaseline,
} from "./agent-memory-report.js";
export {
  readRepeatOutcomes,
  type RepeatOutcomeRead,
  type RepeatQuestion,
  type SentBackReasonOf,
} from "./repeated-mistake-questions.js";
export {
  agentMemoryCanonUnchecked,
  type AgentMemoryCanonUnchecked,
} from "./agent-memory-canon-state.js";
