// What attention shows of work agents send between conversations (ADR-0698).
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * Sent work that waits longer than it should. It goes out by itself, so it is Lervo debt and waits
 * for no one. It carries identifiers, counts, and times, never text.
 */
export interface RoomSendsHeldAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "room_sends_held";
  state: "lervo_debt";
  /**
   * `loop`: two conversations of one agent keep answering each other. `overdue`: its time came and
   * nothing carried it. `unconfirmed`: it was offered, and the provider has not shown it has it.
   * `paused`: its recipient is paused or cannot be found now. `store_full`: half of a bound is used.
   */
  reason: "loop" | "overdue" | "unconfirmed" | "paused" | "store_full";
  /** The conversation it goes to; null for `store_full`. */
  workspaceId: string | null;
  /** For a loop, the conversation it comes from. */
  fromWorkspaceId: string | null;
  /** The sending agent, when one sender is the reason. */
  agentId: string | null;
  waiting: number;
  /** For a loop: how many times that direction was held. */
  holds: number | null;
  since: string;
}

/** A file of sent work that could not be read and was set aside; only the owner removes it. */
export interface RoomSendsUnreadableAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "room_sends_unreadable";
  state: "action_required";
  /** An absolute path on this host. */
  path: string;
  since: string;
  ageSeconds: number;
}

/** Sent work that neither its recipient nor its sender's conversation can take. It is kept. */
export interface RoomSendUndeliverableAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "room_send_undeliverable";
  state: "lervo_debt";
  workspaceId: string;
  agentId: string;
  waiting: number;
  since: string;
}
