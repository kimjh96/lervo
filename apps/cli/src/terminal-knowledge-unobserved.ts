// What a session holds as delivered must be what reached its model (delivery, "Observing injection
// and use"). A delivery recorded as made can still miss the model: a hook that passes its deadline
// prints nothing while its delivery work, already recorded, runs on. When the observer settles such
// a delivery and finds an item missing from the transcript, the item leaves the session's delivered
// set, so the next delivery sends it again.
import type { PendingKnowledgeObservation } from "./terminal-knowledge-pending-observations.js";
import type { TerminalKnowledgeSession } from "./terminal-knowledge-session.js";

/** How often one item, at one content hash, goes again before it is left as it is. */
export const MAXIMUM_REDELIVERIES = 3;

export interface SettledKnowledgeDelivery {
  pending: PendingKnowledgeObservation;
  unknown: readonly string[];
  unknownMemory: readonly string[];
}

/**
 * The session without the delivered items its settled deliveries did not show, and the items it
 * sends again. An item leaves only while the session still holds the text that delivery carried: one
 * delivered again meanwhile, or whose text changed since, keeps what the session holds now. An item
 * sent again `MAXIMUM_REDELIVERIES` times at the same text stays, so a text the transcript never
 * shows whole is not sent at every call.
 */
export function withoutUnobservedDeliveries(
  session: TerminalKnowledgeSession,
  settled: readonly SettledKnowledgeDelivery[],
): { session: TerminalKnowledgeSession; redelivered: string[] } {
  const delivered = { ...session.delivered };
  const counts = { ...session.redelivered };
  const redelivered: string[] = [];
  const release = (itemId: string, held: string, contentHash: string) => {
    const key = `${itemId}@${contentHash}`;
    const count = counts[key] ?? 0;
    if (delivered[itemId] !== held || count >= MAXIMUM_REDELIVERIES) return;
    delete delivered[itemId];
    counts[key] = count + 1;
    redelivered.push(itemId);
  };
  for (const { pending, unknown, unknownMemory } of settled) {
    for (const rule of pending.rules)
      if (unknown.includes(rule.ruleId)) release(rule.ruleId, rule.contentHash, rule.contentHash);
    for (const item of pending.memory ?? [])
      if (unknownMemory.includes(item.itemId))
        release(
          item.itemId,
          item.form === "subject" ? `subject:${item.contentHash}` : item.contentHash,
          item.contentHash,
        );
  }
  if (redelivered.length === 0) return { session, redelivered };
  return { session: { ...session, delivered, redelivered: counts }, redelivered };
}
