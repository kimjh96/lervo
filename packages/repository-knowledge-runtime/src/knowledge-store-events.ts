// Store events and their drafts: an event's ID derives from its type and identity, so recording
// the same occurrence again is the same event. Writes that publish a version live in
// knowledge-store.ts; this module records what names no version.
import type {
  EventDraftV20,
  EventDraftV21,
  EventDraftV23,
  EventDraftV24,
  EventDraftV29,
  EventDraftV31,
  EventDraftV34,
  EventDraftV35,
} from "@lervo/event-contract";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";

import * as eventIdentity from "./knowledge-store-event-identity.js";
import { requireWritable, storeEventSchemaVersion } from "./knowledge-store-writability.js";

export type KnowledgeStoreEventType = Extract<EventDraftV24["type"], `knowledge.${string}`>;

export type StoreDraft =
  | EventDraftV20
  | EventDraftV21
  | EventDraftV23
  | EventDraftV24
  | EventDraftV29
  | EventDraftV31
  | EventDraftV34
  | EventDraftV35;

/** An event a write records in the same transaction as the version it publishes. */
export interface KnowledgeVersionEvent {
  type: KnowledgeStoreEventType;
  /** The payload without `occurredAt`, which the write sets. */
  payload: Record<string, unknown>;
  /**
   * What the event's ID derives from, when a writer must later ask whether it was recorded, as
   * for a declined proposal; the payload with its time by default, so a repeat is a new event.
   */
  identity?: unknown;
  /** The schema an event with a later schema's fields names; the store's own by default. */
  schemaVersion?: StoreDraft["schemaVersion"];
}

/**
 * A store event draft, its ID derived from its type and `identity` (the payload by default) so a
 * repeat is the same event. An event type a later schema adds names that schema; any other is
 * written at the store's own.
 */
export function draft(
  storage: KnowledgeStoreStorage,
  type: KnowledgeStoreEventType,
  payload: Record<string, unknown>,
  identity: unknown = payload,
  schemaVersion: StoreDraft["schemaVersion"] = storeEventSchemaVersion(storage),
): StoreDraft {
  const id = eventIdentity.knowledgeStoreEventDigest(type, identity);
  return {
    eventId: `evt_${id}`,
    projectId: storage.manifest.projectId,
    runId: `run_${id}`,
    sessionId: `ses_${id}`,
    type,
    schemaVersion,
    occurredAt: String(payload.occurredAt),
    actor: { kind: "system" },
    policyVersion: sha256("lervo.knowledge-store.v1"),
    payload,
  } as StoreDraft;
}

/** Appends one store event, once: a repeat of the same identity is the same event. */
export function appendKnowledgeStoreEvent(
  storage: KnowledgeStoreStorage,
  type: KnowledgeStoreEventType,
  payload: Record<string, unknown>,
  identity?: unknown,
  schemaVersion?: StoreDraft["schemaVersion"],
): string {
  const event = draft(storage, type, payload, identity, schemaVersion);
  if (!storage.events.get(event.eventId)) storage.events.append(event);
  return event.eventId;
}

/**
 * Records one store event that names no version: an observed violation, a migration phase, a
 * merge of histories, a checked action, or an acknowledgement. `identity` names the occurrence, so
 * recording it again is the same event.
 */
export function recordKnowledgeStoreEvent(
  storage: KnowledgeStoreStorage,
  type: eventIdentity.VersionlessKnowledgeStoreEventType,
  payload: Record<string, unknown>,
  identity: unknown,
): string {
  requireWritable(storage);
  return appendKnowledgeStoreEvent(storage, type, payload, identity);
}

/**
 * Records an event a published version should have carried and does not, such as one a write
 * before versions carried their events left out. A version publishes its events with it now.
 */
export function recordMissingKnowledgeVersionEvent(
  storage: KnowledgeStoreStorage,
  event: KnowledgeVersionEvent,
  now: Date,
): string {
  requireWritable(storage);
  return appendKnowledgeStoreEvent(
    storage,
    event.type,
    { ...event.payload, occurredAt: now.toISOString() },
    undefined,
    event.schemaVersion,
  );
}
