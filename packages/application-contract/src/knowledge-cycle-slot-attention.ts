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
  /** The holder's registered name; null when the registry does not name it or did not read. */
  repository: string | null;
  /** The code of the registry's failed read, which leaves the name unknown; null when it read. */
  registryUnreadable: string | null;
  heldSince: string;
  /** The step the holder is in as last recorded; null when it recorded none: unknown. */
  step: string | null;
  stepSince: string | null;
  waiting: number;
  waitingSince: string;
  /** ADR-0982: the holder's cycle has reached its bound and is in work that has to end first. */
  pastBound: boolean;
}

/** ADR-0960: the slot's database did not answer, so who holds the slot is unknown, not nobody. */
export interface KnowledgeCycleSlotUnreadableAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "knowledge_cycle_slot_unreadable";
  state: "observed";
  code: string;
}
