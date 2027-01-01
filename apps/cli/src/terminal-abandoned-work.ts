// Work a hook's deadline gave up on. The in-process hook drops it by exiting. A context server
// process serves the next hook instead, so it has to know whether such work still runs: each
// deadline reports the work it abandoned here, and the served hook waits for it before the next
// request (resident-context-socket.md). Elapsed time cannot tell: a slow hook whose work all
// finished left nothing behind, and a fast one may have.
import type { ExecutionStageId } from "@lervo/execution-contract";

/**
 * What a hook's work is, as a process that exits for it names it in the host's log: a stage, or
 * one bounded read or record. A code name only, never a path, session, or prompt.
 */
export type TerminalWorkName =
  | ExecutionStageId
  | "base_context"
  | "branch_recheck"
  | "branch_snapshot"
  | "cached_base"
  | "claim"
  | "claim_decision"
  | "claim_record"
  | "commit_freshness"
  | "decision_comparison"
  | "decision_status"
  /** The record of a text a tool call's answer gave, in a duty check trial (ADR-0974). */
  | "duty_check"
  | "every_reply_rules"
  | "failure_record"
  /** The hook itself, which had not answered. */
  | "hook"
  | "knowledge_delivery"
  /** A tool call's line check of the session's new words (ADR-0854), parked from its first call. */
  | "line_check"
  | "merge_refusal_record"
  | "new_instructions"
  | "observation_close"
  | "old_messages"
  | "stopped_services"
  /** The check of a promise asked again (ADR-1118), parked from its first call. */
  | "promise_check"
  /** Whether an agent has a record it did not have when its promise was judged (ADR-1118). */
  | "promise_records"
  | "prompt_knowledge"
  | "prompt_memory"
  | "proposal_check"
  | "push_refusal_record"
  | "release_hold"
  | "room_block"
  | "rule_call_refusal_record"
  /** Whether the rules a hold or a send-back names are still in force (ADR-0955). */
  | "rule_standing"
  /** A tool call's delivery of what the session's send-back record holds (ADR-0854). */
  | "send_back"
  | "session_agent"
  | "session_start"
  | "resume"
  | "checkpoint"
  | "compaction_instruction"
  | "session_start_knowledge"
  | "subagent_start"
  | "stage_record"
  | "stop_launch"
  | "merge_result_check"
  | "next_steps_check"
  | "text_handoff_check"
  | "turn_freshness"
  /** The turn's earlier messages, read for the hand-off check at `Stop`. */
  | "turn_texts"
  /** A turn's judgment against the owner rules (ADR-0738), bounded by the handler's time left. */
  | "turn_judgment"
  | "turn_rules_end"
  /** The look at `Stop` for files the turn's shell commands wrote (ADR-0886). */
  | "turn_writes"
  | "unchecked_record"
  | "unchecked_write"
  /** The context server's own warming, which a hook waits for before it runs. */
  | "warming"
  | "work_change"
  /** The check of what the checkout's new commits wrote (ADR-0968), parked from its first call. */
  | "written_check"
  /** A tool call's delivery of a break that check found in a file. */
  | "written_send_back";

let listener: ((work: Promise<unknown>, name: TerminalWorkName) => void) | null = null;

/**
 * Receives each piece of work a deadline abandons from now on, or stops with `null`. A context
 * server process serves one hook at a time and watches only while it does.
 */
export function watchAbandonedTerminalWork(
  next: ((work: Promise<unknown>, name: TerminalWorkName) => void) | null,
): void {
  listener = next;
}

/** Reports `work`, named `name`, that a deadline stopped waiting for while it may still run. */
export function abandonTerminalWork(work: Promise<unknown>, name: TerminalWorkName): void {
  listener?.(work, name);
}
