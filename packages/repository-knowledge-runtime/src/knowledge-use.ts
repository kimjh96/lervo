import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  measureKnowledgeUse,
  type KnowledgeUseAcknowledgement,
  type KnowledgeUseDelivery,
  type KnowledgeUseMeasurement,
} from "@lervo/repository-knowledge";

const PAGE = 500;

/**
 * The store's used share (delivery, "Observing injection and use"), from every delivery record and
 * every acknowledgement, read in bounded pages. The store is the project's, so its totals are the
 * repository's.
 */
export function measureKnowledgeStoreUse(storage: KnowledgeStoreStorage): KnowledgeUseMeasurement {
  const deliveries: KnowledgeUseDelivery[] = [];
  const acknowledgements: KnowledgeUseAcknowledgement[] = [];
  let afterSeq = 0;
  for (;;) {
    const page = storage.events.list({
      afterSeq,
      limit: PAGE,
      types: ["knowledge.delivery.recorded", "knowledge.delivery.acknowledged"],
    });
    for (const event of page) {
      const payload = event.payload as Record<string, unknown>;
      const ruleIds = (field: string) =>
        Array.isArray(payload[field])
          ? (payload[field] as unknown[]).filter((id): id is string => typeof id === "string")
          : [];
      if (typeof payload.sessionDigest !== "string") continue;
      if (event.type === "knowledge.delivery.recorded")
        deliveries.push({
          sessionDigest: payload.sessionDigest,
          // A record without an adapter predates the field; it is counted, under `unknown`.
          adapter: typeof payload.adapter === "string" ? payload.adapter : "unknown",
          loadedRuleIds: ruleIds("loadedRuleIds"),
        });
      else
        acknowledgements.push({
          sessionDigest: payload.sessionDigest,
          appliedRuleIds: ruleIds("appliedRuleIds"),
        });
    }
    if (page.length < PAGE) break;
    afterSeq = page.at(-1)!.seq;
  }
  return measureKnowledgeUse({ deliveries, acknowledgements });
}
