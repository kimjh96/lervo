// The owner rules a turn's knowledge deliveries carried, as the turn summary counts them (ADR-0687
// delivery): delivered, cut by a budget and never delivered, observed reaching the model, and, apart
// from these, put in the session's system prompt by its hosted launch (ADR-0728).
import type { EventEnvelope } from "@lervo/schemas";

type Payload = Record<string, unknown>;

const payload = (event: EventEnvelope) => event.payload as Payload;

/** A session's owner-rule deliveries from the knowledge store (ADR-0687 delivery). */
export interface KnowledgeDeliveryRecords {
  readonly recorded: readonly EventEnvelope[];
  readonly observed: readonly EventEnvelope[];
  /**
   * Whether the session's adapter can observe a delivery reach the model. Without it, a rule
   * not observed is unknown, not unreached, so the summary leaves `reached` out.
   */
  readonly observable: boolean;
}

const ids = (value: unknown) =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];

/**
 * The owner rules the turn's deliveries carried: those delivered, those a character budget cut
 * that no later delivery of the turn carried, and those its transcript shows reaching the model. A
 * rule not yet due is in none. A turn with neither delivered nor cut rules has no counts.
 */
export function deliveredOwnerRules(
  deliveries: readonly EventEnvelope[],
  records: KnowledgeDeliveryRecords,
): { prepared: number; omitted: number; reached?: number; atLaunch?: number } | undefined {
  // ADR-0728: rules the launch put in the system prompt are counted apart from hook deliveries.
  const launched = deliveries.filter((event) => payload(event).trigger === "launch");
  const atLaunch = new Set(launched.flatMap((event) => ids(payload(event).loadedRuleIds)));
  const hooked = deliveries.filter((event) => payload(event).trigger !== "launch");
  const delivered = new Set(hooked.flatMap((event) => ids(payload(event).loadedRuleIds)));
  const cut = new Set(
    deliveries.flatMap((event) =>
      (Array.isArray(payload(event).omittedRules) ? (payload(event).omittedRules as Payload[]) : [])
        .filter((rule) => rule.reason === "character_limit" && typeof rule.itemId === "string")
        .map((rule) => rule.itemId as string),
    ),
  );
  for (const ruleId of [...delivered, ...atLaunch]) cut.delete(ruleId);
  if (delivered.size === 0 && cut.size === 0 && atLaunch.size === 0) return undefined;
  const launch = atLaunch.size === 0 ? {} : { atLaunch: atLaunch.size };
  if (!records.observable) return { prepared: delivered.size, omitted: cut.size, ...launch };
  const turns = new Set(hooked.map((event) => payload(event).turnDigest));
  const reached = new Set(
    records.observed
      .filter((event) => turns.has(payload(event).turnDigest))
      .flatMap((event) => ids(payload(event).observedRuleIds)),
  );
  return { prepared: delivered.size, omitted: cut.size, reached: reached.size, ...launch };
}
