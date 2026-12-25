// Who sent each turn this core made for a call (pli_79b5ffe8): the agent whose words the turn
// carries, kept by delivery so the call's record and a transcript read later name them.
import type { CrossedRelation } from "./room-crossed-relation.js";
import { deliveredTextDigest } from "./room-envelope.js";

/**
 * The agent whose words a delivered turn carries, as this core named it when it made the turn, and
 * the digest of the turn's text (pli_79b5ffe8). Never read from the text: a session names itself.
 */
export interface DeliverySender {
  readonly fromAgentId: string;
  readonly textDigest: string;
  /**
   * For words from another conversation, how that conversation relates to the receiving one, from
   * their sub-conversation links when this core made the turn (ADR-0763). Not recorded with the call.
   */
  readonly relation?: CrossedRelation;
}

/** Turns whose sender this process keeps; the oldest drop past it. */
const SENDERS_KEPT = 256;

/** By delivery: the sender of each turn this process made, the latest {@link SENDERS_KEPT}. */
export class DeliverySenders {
  private readonly senders = new Map<string, DeliverySender>();

  /** The sender of a turn this process made, as its envelope names it; null for Lervo's own. */
  of(deliveryId: string): DeliverySender | null {
    return this.senders.get(deliveryId) ?? null;
  }

  /** The turn's sender, or none when its words are Lervo's own. */
  keep(
    deliveryId: string,
    fromAgentId: string | null,
    text: string,
    relation: CrossedRelation | undefined,
  ): void {
    this.senders.delete(deliveryId);
    if (fromAgentId === null) return;
    const textDigest = deliveredTextDigest(text);
    this.senders.set(
      deliveryId,
      relation === undefined ? { fromAgentId, textDigest } : { fromAgentId, textDigest, relation },
    );
    if (this.senders.size > SENDERS_KEPT) this.senders.delete(this.senders.keys().next().value!);
  }
}
