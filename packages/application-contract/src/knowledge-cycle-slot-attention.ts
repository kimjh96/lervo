// ADR-0960: what operating attention says about the host's one knowledge cycle slot.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * ADR-0960: another repository's knowledge upkeep waits while one holds the host's only cycle
 * slot. It names the holder, its step, and since when, and asks nothing of anyone. The item goes
 * when nothing waits.
 */
export interface KnowledgeCycleSlotAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "knowledge_cycle_slot";
  state: "informational";
  /** The holder's registered name; null when this host's registry does not name it. */
  repository: string | null;
  heldSince: string;
  /** The step the holder recorded last; null when it recorded none, which reads as unknown. */
  step: string | null;
  stepSince: string | null;
  waiting: number;
  waitingSince: string;
}

/** ADR-0960: the slot's database did not answer, so who holds the slot is unknown, not nobody. */
export interface KnowledgeCycleSlotUnreadableAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "knowledge_cycle_slot_unreadable";
  state: "observed";
  code: string;
}
