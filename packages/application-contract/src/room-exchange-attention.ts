// The attention item of messages a room's exchange holds (Lervo ADE rooms, "Bounds"; ADR-0697).
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * Messages between a conversation's agents that the exchange budget holds instead of dropping
 * (Lervo ADE rooms, "Bounds"): over its window, or between the agents of a loop it stopped. They
 * go out as the window slides, or when the owner speaks or a decider resumes the loop; none waits
 * for the owner. Lervo debt, one item per conversation with messages waiting.
 */
export interface RoomExchangeHeldAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "room_exchange_held";
  state: "lervo_debt";
  workspaceId: string;
  /** Messages waiting: held in full, and the older ones only counted. */
  waiting: number;
  /** When the oldest waiting message was held. */
  since: string;
  /** The loop the exchange stopped in the conversation, or null while none stands. */
  stopped: "loop" | "depth" | null;
  /** The agents the stopped loop's summary went to, who decide whether it goes on. */
  deciders: string[];
  /** No product owner is hired, so the lead decides and the loop is Lervo's debt besides. */
  noProductOwner: boolean;
  /** Leads that resumed their own loop in the last day, with no product owner hired. */
  resumedFromInside: string[];
}
