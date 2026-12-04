// ADR-0717: what operating attention says about the host's check slots. Counts and durations only,
// never a command, path, or session.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * ADR-0717: heavy checks wait in line for the host's check slots. Present while a ticket waits now,
 * or a wait in the last hour lasted at least 5 seconds or gave up. It carries counts and durations
 * only, never a command, path, or session, and needs nothing from anyone.
 */
export interface HeavyCheckQueueAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "heavy_check_queue";
  state: "informational";
  cap: number;
  capSource: "auto" | "set";
  holding: number;
  waiting: number;
  longestCurrentWaitMs: number;
  lastHourWaited: number;
  lastHourLongestWaitMs: number;
  lastHourGaveUp: number;
  /** When the first wait of the last hour ended, or the observation time while one waits now. */
  since: string;
}
