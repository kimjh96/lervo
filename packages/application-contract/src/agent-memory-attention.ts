// ADR-0693: what a hook tells the owner when it could not tell whose agent memory it reads or feeds.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * Hooks that could not tell which agent a session runs as (ADR-0693): the hosted launch records
 * did not read, so a `Stop` captured nothing and a session start, action, or prompt delivered no
 * memory, rather than guess. The item stands until a later hook reads the records again. One item
 * per checkout.
 */
export interface AgentMemoryUnattributedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "agent_memory_unattributed";
  state: "action_required";
  reason: "launch_records_unreadable";
  /** The newest such hook. */
  since: string;
  ageSeconds: number;
  /** Turns whose memory was not captured since the records last read. */
  captures: number;
  /** Hook answers that carried no memory since the records last read. */
  deliveries: number;
}
