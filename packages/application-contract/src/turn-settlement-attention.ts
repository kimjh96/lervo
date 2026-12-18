// pli_47954897: what the attention report shows when the detached turn settlement worker failed.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * A part of the detached `settle-turns` run that failed in its latest run: `worker`, the run as a
 * whole (its lease, the request list, the store, and the writer schema), which settled nothing; or
 * `request`, one turn's record, while the other requests were settled. Turns that ended without a
 * Stop hook stay unrecorded while it fails; a later prompt, session start, or Stop starts the worker
 * again, and a request is dropped after its third failed attempt. One item per part, gone once that
 * part succeeds or no request waits.
 */
export interface TurnSettlementFailedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "turn_settlement_failed";
  state: "observed";
  step: "worker" | "request";
  /** Why the latest run failed, at most 200 characters. */
  code: string;
  /** The first failed run since the part last succeeded, and the newest. */
  firstAt: string;
  since: string;
  ageSeconds: number;
  /** Failed runs since the part last succeeded. */
  failures: number;
}
