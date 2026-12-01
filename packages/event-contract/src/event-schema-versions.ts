export const readableEventSchemaVersions = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
] as const;
/** An event schema version that every reader of this release accepts. */
export type EventSchemaVersion = (typeof readableEventSchemaVersions)[number];
/** A version a repository can activate as its writer; version 1 needs no activation. */
export type ActivatableEventSchemaVersion = Exclude<EventSchemaVersion, 1>;
export const writableEventSchemaVersion = 1 as const;
/** The writer version that carries the ADE's hosted session events (ADR-0613). */
export const hostedSessionEventSchemaVersion = 10 as const;
/** The writer version whose `resource.usage.recorded` may carry a hosted session (ADR-0632). */
export const hostedSessionUsageEventSchemaVersion = 11 as const;
/** The writer version that can record a turn no Stop hook settled (`ending` on `terminal.turn.observed`). */
export const turnEndingEventSchemaVersion = 12 as const;
/** The writer version whose `execution.stages.observed` may say how a hook's answer was delivered. */
export const hookDeliveryEventSchemaVersion = 13 as const;
/** The writer version that records a prompt answered from the cached base (ADR-0645). */
export const baseDeliveryEventSchemaVersion = 14 as const;
/** The writer version that records agents mentioning each other in a conversation (ADR-0641). */
export const roomEventSchemaVersion = 15 as const;
/** The writer version whose `terminal.context.prepared` may count the turn's owner rules. */
export const appliedInstructionsEventSchemaVersion = 15 as const;
/** The writer version that records a conversation's claims, and an agent's conversation notes. */
export const coordinationEventSchemaVersion = 16 as const;
/**
 * The writer version that records a turn answered from the cached base, and a settled turn whose
 * repository change was not observed or that expired (ADR-0669).
 */
export const unobservedTurnEventSchemaVersion = 17 as const;
/** The writer version that records a conversation's lease narrowing at its turn's end. */
export const leaseNarrowingEventSchemaVersion = 18 as const;
/**
 * The writer version that first defined the Lervo knowledge store's events, as 0.76.0 shipped
 * them (ADR-0687). Lervo never writes knowledge records at this version.
 */
export const knowledgeStoreEventSchemaVersion = 19 as const;
/**
 * The writer version that records the knowledge store and its delivery: a delivery's adapter and
 * decision, a delivery with no agent, what reached the model, and rule profiles (ADR-0687).
 */
export const knowledgeRecordsEventSchemaVersion = 20 as const;
