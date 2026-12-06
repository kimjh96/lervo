// Which event schema the knowledge store writes at, and whether a repository's writer lets it
// write yet. A store never holds an event a reader of the repository cannot read.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

/**
 * ADR-0687 events are read by every release that knows event schema 19, and written only at schema
 * 20 once a repository activates that writer. Schema 19 stays frozen as shipped in 0.76.0, so a
 * 0.76.0 reader never meets a field it refuses; it blocks activating 20 instead.
 */
export const KNOWLEDGE_STORE_EVENT_SCHEMA_VERSION = 20;
/**
 * Agent memory (ADR-0693) is schema 21: its item kind and the memory fields of delivery. Once a
 * repository's writer selects 21, every store event is written at 21; below it, at 20, and no
 * memory is written.
 */
export const AGENT_MEMORY_EVENT_SCHEMA_VERSION = 21;
/**
 * The `launch` delivery trigger (ADR-0728) is schema 23. Once a repository's writer selects 23,
 * every store event is written at 23; below it, a launch's delivery keeps `session_start`.
 */
export const LAUNCH_DELIVERY_EVENT_SCHEMA_VERSION = 23;

export type KnowledgeStoreErrorCode =
  | "knowledge_store_inactive"
  | "knowledge_content_invalid"
  | "knowledge_content_missing"
  | "knowledge_acknowledgement_invalid"
  | "knowledge_rule_missing"
  | "knowledge_rule_change_refused"
  /** Another write changed the rule's profile on every attempt; nothing was stored. */
  | "knowledge_write_raced";

export class KnowledgeStoreError extends Error {
  constructor(
    readonly code: KnowledgeStoreErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "KnowledgeStoreError";
  }
}

/** Whether this repository's writer records knowledge store events (schema 20) yet. */
export function knowledgeStoreWritable(storage: KnowledgeStoreStorage): boolean {
  return (storage.writableEventSchemaVersion ?? 1) >= KNOWLEDGE_STORE_EVENT_SCHEMA_VERSION;
}

/** Whether this repository's writer records agent memory (schema 21) yet. */
export function agentMemoryWritable(storage: KnowledgeStoreStorage): boolean {
  return (storage.writableEventSchemaVersion ?? 1) >= AGENT_MEMORY_EVENT_SCHEMA_VERSION;
}

/** Whether this repository's writer records the `launch` delivery trigger (schema 23) yet. */
export function launchDeliveryWritable(storage: KnowledgeStoreStorage): boolean {
  return (storage.writableEventSchemaVersion ?? 1) >= LAUNCH_DELIVERY_EVENT_SCHEMA_VERSION;
}

/** The schema the store's events are written at: 23 or 21 once the writer selects it, else 20. */
export function storeEventSchemaVersion(storage: KnowledgeStoreStorage): 20 | 21 | 23 {
  if (launchDeliveryWritable(storage)) return LAUNCH_DELIVERY_EVENT_SCHEMA_VERSION;
  return agentMemoryWritable(storage)
    ? AGENT_MEMORY_EVENT_SCHEMA_VERSION
    : KNOWLEDGE_STORE_EVENT_SCHEMA_VERSION;
}

export function requireMemoryWritable(storage: KnowledgeStoreStorage): void {
  if (!agentMemoryWritable(storage))
    throw new KnowledgeStoreError(
      "knowledge_store_inactive",
      "Agent memory writes event schema 21, which this repository activates once every reader supports it (`lervo upgrade`).",
    );
}

export function requireWritable(storage: KnowledgeStoreStorage): void {
  if (!knowledgeStoreWritable(storage))
    throw new KnowledgeStoreError(
      "knowledge_store_inactive",
      "The knowledge store writes event schema 20, which this repository activates once every reader supports it (`lervo upgrade`).",
    );
}
