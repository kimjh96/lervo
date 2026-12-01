// ADR-0693: what a `Stop` tells the owner when it could not tell whose agent memory a turn feeds.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * Agent turns whose memory capture a `Stop` skipped (ADR-0693): it could not read the hosted
 * launch records, so it could not tell which agent the session runs as and queued nothing rather
 * than guess. The item stands until a later `Stop` reads the records again. One item per checkout.
 */
export interface AgentMemoryCaptureSkippedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "agent_memory_capture_skipped";
  state: "action_required";
  reason: "launch_records_unreadable";
  /** The newest such `Stop`. */
  since: string;
  ageSeconds: number;
  /** How many turns were skipped since the records last read. */
  count: number;
}
