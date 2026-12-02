// ADR-0696: what the owner sees when Lervo could not deliver an agent's wake (a captured
// commitment's wake, or a commitment's resume on the event it waited on) to any of its sessions.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * Wakes Lervo could not deliver after 8 attempts (ADR-0696, "Events" and "What the gate sees"). A
 * wake is never dropped: the core-link resident keeps trying every 15 minutes, and the item stands
 * until each named commitment's wake is delivered.
 */
export interface CommitmentDeliveryFailedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "commitment_delivery_failed";
  state: "action_required";
  reason: "delivery_failed";
  /** `captured_wake` (a commitment captured after its turn) or `event_resume` (a wait that ended). */
  source: "captured_wake" | "event_resume";
  /** The commitments whose holders wait for the wake. */
  commitmentIds: string[];
  /** The first delivery that reached the bound, in this run of failures. */
  since: string;
  /** The latest failed attempt. */
  lastAt: string;
}
