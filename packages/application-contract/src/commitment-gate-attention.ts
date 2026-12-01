// ADR-0696: what a turn end tells the owner when its commitment gate could not tell whose
// commitments to check.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * `Stop`s whose commitment gate could not read the hosted launch records (ADR-0696 part 1), so it
 * could not tell whose commitments to check and the turns ended unchecked. No agent is known, so
 * no room line reaches a lead; this item names them while the last one is under a day old.
 */
export interface CommitmentGateUncheckedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "commitment_gate_unchecked";
  state: "action_required";
  reason: "launch_records_unreadable";
  /** The newest such `Stop`. */
  since: string;
  ageSeconds: number;
  /** How many such `Stop`s the last day holds. */
  count: number;
}
