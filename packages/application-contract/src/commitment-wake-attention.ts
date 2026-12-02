// ADR-0696: what the owner sees when Lervo could not wake the holder of a captured commitment:
// its record could not be written or read, or its delivery keeps failing; Lervo tries again.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * Wakes of captured commitments' holders that wait (ADR-0696, "What the gate sees"), one item per
 * reason. Lervo records each wake before it delivers it, and confirms each delivery: a record it
 * could not write, records or a store it could not read, or a delivery that failed
 * `DELIVERY_ATTEMPTS` times in a row keep the holder waiting until a later try succeeds.
 */
export interface CommitmentWakeMissedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "commitment_wake_missed";
  state: "action_required";
  reason: "record_unwritable" | "records_unreadable" | "store_unreadable" | "delivery_failed";
  /** The commitments whose holders wait to be woken; empty when nothing could be read. */
  commitmentIds: string[];
  /** The first look that found this reason, in this run of misses. */
  since: string;
  /** The latest such look. */
  lastAt: string;
}
