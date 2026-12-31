import type { OperatingAttentionItemV1 } from "@lervo/application-contract";

import { agentMemoryStepStep } from "./agent-memory-step-attention.js";
import { captureSourceStep } from "./capture-source-attention.js";
import { detachedRunRecordStep } from "./detached-run-attention.js";
import { knowledgeLifecycleRecordingStep } from "./knowledge-lifecycle-recording-attention.js";
import { knowledgeObserverStep } from "./knowledge-observer-attention.js";
import { ownerTurnStepStep } from "./owner-turn-step-attention.js";
import { privateRecordStep } from "./private-record-attention.js";
import { turnSettlementStep } from "./turn-settlement-attention.js";
import { uncheckedTurnStep } from "./unchecked-turn-attention.js";

type FailedStepItem = Extract<
  OperatingAttentionItemV1,
  {
    kind:
      | "agent_memory_step_failed"
      | "knowledge_observer_failed"
      | "turn_settlement_failed"
      | "knowledge_lifecycle_recording_failed"
      | "owner_turn_step_failed"
      | "detached_run_record_unreadable"
      | "private_records_set_aside"
      | "turn_left_unchecked"
      | "unchecked_turns_unreadable"
      | "instruction_capture_source_unreadable";
  }
>;

/**
 * Who moves a step nobody watched that failed, or whose failure record does not read. A background
 * step runs again on its own, and a session's next turn end checks again; nothing waits on the
 * owner.
 */
export function failedStep(item: FailedStepItem) {
  switch (item.kind) {
    case "agent_memory_step_failed":
      return agentMemoryStepStep(item);
    case "knowledge_observer_failed":
      return knowledgeObserverStep(item);
    case "turn_settlement_failed":
      return turnSettlementStep(item);
    case "knowledge_lifecycle_recording_failed":
      return knowledgeLifecycleRecordingStep(item);
    case "owner_turn_step_failed":
      return ownerTurnStepStep(item);
    case "detached_run_record_unreadable":
      return detachedRunRecordStep(item);
    case "private_records_set_aside":
      return privateRecordStep(item);
    case "turn_left_unchecked":
    case "unchecked_turns_unreadable":
      return uncheckedTurnStep(item);
    case "instruction_capture_source_unreadable":
      return captureSourceStep(item);
  }
}
