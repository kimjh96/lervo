// ADR-0696: what the owner sees when Lervo could not wake the holder of a captured commitment
// (its record could not be written or read, or its delivery keeps failing), or could not deliver
// the resume of a commitment whose wait ended; Lervo tries again either way.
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

/**
 * Resumes of commitments whose forge wait ended (ADR-0696 part 2, "Event resume") that no session
 * of the holder took after `DELIVERY_ATTEMPTS` deliveries. Lervo keeps trying each every 15
 * minutes while its wait is still the commitment's current one.
 */
export interface CommitmentResumeMissedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "commitment_resume_missed";
  state: "action_required";
  reason: "delivery_failed";
  /** The commitments whose holders wait to be resumed. */
  commitmentIds: string[];
  /** The first delivery that reached the bound, in this run of failures. */
  since: string;
  /** The latest failed delivery past the bound. */
  lastAt: string;
}
