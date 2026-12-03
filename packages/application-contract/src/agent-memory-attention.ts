// ADR-0693: what a hook tells the owner when it could not tell whose agent memory it reads or feeds.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * Hooks that could not tell which agent a session runs as (ADR-0693): the hosted launch records
 * did not read, so a `Stop` captured nothing and a session start, action, or prompt delivered no
 * memory, rather than guess. `action_required` while the records still do not read, and
 * `informational` once a hook reads them again, saying what was lost, because the missed turns'
 * memory is never recovered. It clears a day after the last such hook. One item per checkout.
 */
export interface AgentMemoryUnattributedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "agent_memory_unattributed";
  state: "action_required" | "informational";
  reason: "launch_records_unreadable";
  /** The first and the newest such hook. */
  firstAt: string;
  since: string;
  ageSeconds: number;
  /** When a hook read the records again, or null while they still do not read. */
  recoveredAt: string | null;
  /** Turns whose memory was not captured. */
  captures: number;
  /** Hook answers that carried no memory. */
  deliveries: number;
}

/**
 * Agent memory capture is behind (ADR-0693): the oldest queued turn ended more than a day ago, or
 * records were set aside in the last seven days, ones that did not read or turns no call settled.
 * It is Lervo debt shown with its age, not an owner task: capture catches up when agents rest,
 * and set-aside records are kept for inspection. One item per checkout.
 */
export interface AgentMemoryBehindAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "agent_memory_behind";
  state: "informational";
  /** Turns waiting for capture. */
  queued: number;
  /** When the oldest queued turn ended; null when none waits. */
  oldestEnqueuedAt: string | null;
  /** Records set aside in the last seven days. */
  unreadable: number;
  abandoned: number;
  /** The oldest queued turn's end, or else the newest set-aside record's move. */
  since: string;
  ageSeconds: number;
}
