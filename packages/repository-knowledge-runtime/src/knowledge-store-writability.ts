// Which event schema the knowledge store writes at, and whether a repository's writer lets it
// write yet. A store never holds an event a reader of the repository cannot read.
import {
  actionCheckCauseEventSchemaVersion,
  agentMemoryEventSchemaVersion,
  eventWriterTooOldMessages,
  knowledgeStoreWriteEventSchemaVersion,
  memoryDeliveryMeasureEventSchemaVersion,
  deliveryContextEventSchemaVersion,
  documentProposalEndEventSchemaVersion,
  ruleDeliveryFormEventSchemaVersion,
  turnRulesCheckedEventSchemaVersion,
  writerEventSchemaVersion,
} from "@lervo/event-contract";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

/**
 * ADR-0687 events are read by every release that knows event schema 19, and written only at schema
 * 20 once a repository activates that writer. Schema 19 stays frozen as shipped in 0.76.0, so a
 * 0.76.0 reader never meets a field it refuses; it blocks activating 20 instead.
 */
export const KNOWLEDGE_STORE_EVENT_SCHEMA_VERSION = knowledgeStoreWriteEventSchemaVersion;
/**
 * Agent memory (ADR-0693) is schema 21: its item kind and the memory fields of delivery. Once a
 * repository's writer selects 21, every store event is written at 21; below it, at 20, and no
 * memory is written.
 */
export const AGENT_MEMORY_EVENT_SCHEMA_VERSION = agentMemoryEventSchemaVersion;
/**
 * `knowledge.turn.rules_checked` (pli_c15a8772) is schema 23's only addition. It is written at 23
 * once a repository's writer selects 23, and not at all below it; every other store event keeps
 * its version.
 */
export const TURN_RULES_CHECKED_EVENT_SCHEMA_VERSION = turnRulesCheckedEventSchemaVersion;
/**
 * The `launch` trigger of `knowledge.delivery.recorded` (ADR-0728) rides on the same schema 23 and
 * under the same rule: such a delivery is written at 23 once a repository's writer selects 23, and
 * below it keeps `session_start` at the store's own version.
 */
export const LAUNCH_DELIVERY_EVENT_SCHEMA_VERSION = turnRulesCheckedEventSchemaVersion;
/**
 * How many characters of agent memory a delivery carried and how long choosing them took
 * (ADR-0726, pli_e0986999) are schema 24's only addition. A delivery that carries them is written
 * at 24 once a repository's writer selects 24; below it the delivery is written without them.
 */
export const MEMORY_DELIVERY_MEASURE_EVENT_SCHEMA_VERSION = memoryDeliveryMeasureEventSchemaVersion;
/**
 * Why a `failed_open` action check let its action run, the check's token, and what a check that
 * missed its deadline decided afterwards (ADR-0855) are schema 29's only addition. A check that
 * carries them is written at 29 once a repository's writer selects 29; below it, without them.
 */
export const ACTION_CHECK_CAUSE_EVENT_SCHEMA_VERSION = actionCheckCauseEventSchemaVersion;

/**
 * The form each rule of an answer arrived in and the kind of each call it answered (ADR-0853) are
 * schema 31's only addition. A delivery that carries them is written at 31 once a repository's
 * writer selects 31; below it, without them, and one that would carry nothing else is not written.
 */
export const RULE_DELIVERY_FORM_EVENT_SCHEMA_VERSION = ruleDeliveryFormEventSchemaVersion;

/**
 * Which context of its session a delivery went to (ADR-1021) is schema 34's only addition. A
 * delivery that names it is written at 34 once a repository's writer selects 34; below it, without.
 */
export const DELIVERY_CONTEXT_EVENT_SCHEMA_VERSION = deliveryContextEventSchemaVersion;

/**
 * How a proposal ended that no commit applied and no session declined (ADR-1181) is schema 35's
 * only addition. It is written at 35 once a repository's writer selects 35, and not at all below.
 */
export const DOCUMENT_PROPOSAL_END_EVENT_SCHEMA_VERSION = documentProposalEndEventSchemaVersion;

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
  return (
    writerEventSchemaVersion(storage.writableEventSchemaVersion) >=
    KNOWLEDGE_STORE_EVENT_SCHEMA_VERSION
  );
}

/** Whether this repository's writer records agent memory (schema 21) yet. */
export function agentMemoryWritable(storage: KnowledgeStoreStorage): boolean {
  return (
    writerEventSchemaVersion(storage.writableEventSchemaVersion) >=
    AGENT_MEMORY_EVENT_SCHEMA_VERSION
  );
}

/** Whether this repository's writer records the owner rules a turn's writes met (schema 23). */
export function turnRulesCheckedWritable(storage: KnowledgeStoreStorage): boolean {
  return (
    writerEventSchemaVersion(storage.writableEventSchemaVersion) >=
    TURN_RULES_CHECKED_EVENT_SCHEMA_VERSION
  );
}

/** Whether this repository's writer records the `launch` delivery trigger (schema 23) yet. */
export function launchDeliveryWritable(storage: KnowledgeStoreStorage): boolean {
  return (
    writerEventSchemaVersion(storage.writableEventSchemaVersion) >=
    LAUNCH_DELIVERY_EVENT_SCHEMA_VERSION
  );
}

/** Whether this repository's writer records a delivery's memory measures (schema 24) yet. */
export function memoryDeliveryMeasureWritable(storage: KnowledgeStoreStorage): boolean {
  return (
    writerEventSchemaVersion(storage.writableEventSchemaVersion) >=
    MEMORY_DELIVERY_MEASURE_EVENT_SCHEMA_VERSION
  );
}

/** Whether this repository's writer records a failed-open check's cause and token (schema 29). */
export function actionCheckCauseWritable(storage: KnowledgeStoreStorage): boolean {
  return (
    writerEventSchemaVersion(storage.writableEventSchemaVersion) >=
    ACTION_CHECK_CAUSE_EVENT_SCHEMA_VERSION
  );
}

/** Whether this repository's writer records rule forms and call kinds (schema 31) yet. */
export function ruleDeliveryFormWritable(storage: KnowledgeStoreStorage): boolean {
  return (
    writerEventSchemaVersion(storage.writableEventSchemaVersion) >=
    RULE_DELIVERY_FORM_EVENT_SCHEMA_VERSION
  );
}

/** Whether this repository's writer records which context a delivery went to (schema 34) yet. */
export function deliveryContextWritable(storage: KnowledgeStoreStorage): boolean {
  return (
    writerEventSchemaVersion(storage.writableEventSchemaVersion) >=
    DELIVERY_CONTEXT_EVENT_SCHEMA_VERSION
  );
}

/** Whether this repository's writer records how a proposal ended (schema 35) yet. */
export function documentProposalEndWritable(storage: KnowledgeStoreStorage): boolean {
  return (
    writerEventSchemaVersion(storage.writableEventSchemaVersion) >=
    DOCUMENT_PROPOSAL_END_EVENT_SCHEMA_VERSION
  );
}

/** The schema the store's events are written at: 21 once the writer selects it, else 20. */
export function storeEventSchemaVersion(storage: KnowledgeStoreStorage): 20 | 21 {
  return agentMemoryWritable(storage)
    ? AGENT_MEMORY_EVENT_SCHEMA_VERSION
    : KNOWLEDGE_STORE_EVENT_SCHEMA_VERSION;
}

export function requireMemoryWritable(storage: KnowledgeStoreStorage): void {
  if (!agentMemoryWritable(storage))
    throw new KnowledgeStoreError(
      "knowledge_store_inactive",
      eventWriterTooOldMessages.agentMemory,
    );
}

export function requireWritable(storage: KnowledgeStoreStorage): void {
  if (!knowledgeStoreWritable(storage))
    throw new KnowledgeStoreError(
      "knowledge_store_inactive",
      eventWriterTooOldMessages.knowledgeStore,
    );
}
