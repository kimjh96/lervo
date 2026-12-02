// ADR-0696: what the owner sees when Lervo could not record the wake of a captured commitment's
// holder, so it woke no one and tries again.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * Wakes of captured commitments' holders that wait (ADR-0696, "What the gate sees"): Lervo records
 * each wake before it delivers it, and a record it could not write, or wake records it could not
 * read, wakes no one until they can. The item stands while they wait.
 */
export interface CommitmentWakeUnrecordedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "commitment_wake_unrecorded";
  state: "action_required";
  /** `record_unwritable`, `records_unreadable`, or `store_unreadable`. */
  reason: "record_unwritable" | "records_unreadable" | "store_unreadable";
  /** The commitments whose holders wait to be woken; empty when the records did not read. */
  commitmentIds: string[];
  /** The first look that could not wake, in this run of misses. */
  since: string;
  /** The latest such look. */
  lastAt: string;
}
