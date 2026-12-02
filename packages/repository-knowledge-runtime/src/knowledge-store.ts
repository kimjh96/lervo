import type { EventDraftV20, EventDraftV21 } from "@lervo/event-contract";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  decideKnowledgeWrite,
  foldKnowledgeStore,
  KNOWLEDGE_STORE_LEDGER_EVENT_TYPES,
  sha256,
  type KnowledgeStoreEvent,
  type KnowledgeStoreLedger,
  type KnowledgeWriteDecision,
  type KnowledgeWriteRequest,
  type KnowledgeWriter,
} from "@lervo/repository-knowledge";

import {
  KnowledgeStoreError,
  requireMemoryWritable,
  requireWritable,
  storeEventSchemaVersion,
} from "./knowledge-store-writability.js";

export {
  AGENT_MEMORY_EVENT_SCHEMA_VERSION,
  agentMemoryWritable,
  KNOWLEDGE_STORE_EVENT_SCHEMA_VERSION,
  KnowledgeStoreError,
  type KnowledgeStoreErrorCode,
  knowledgeStoreWritable,
} from "./knowledge-store-writability.js";

const PAGE = 500;
const MAXIMUM_ITEM_BYTES = 64 * 1024;

/** Reads every store event in sequence order and folds it; bounded pages, no whole-log read. */
export function readKnowledgeStore(storage: KnowledgeStoreStorage): KnowledgeStoreLedger {
  const events: KnowledgeStoreEvent[] = [];
  let afterSeq = 0;
  for (;;) {
    const page = storage.events.list({
      afterSeq,
      limit: PAGE,
      types: KNOWLEDGE_STORE_LEDGER_EVENT_TYPES,
    });
    for (const event of page)
      events.push({ type: event.type, payload: event.payload } as KnowledgeStoreEvent);
    if (page.length < PAGE) break;
    afterSeq = page.at(-1)!.seq;
  }
  return foldKnowledgeStore(events);
}

export type KnowledgeStoreEventType = Extract<EventDraftV21["type"], `knowledge.${string}`>;

/** An event a write records in the same transaction as the version it publishes. */
export interface KnowledgeVersionEvent {
  type: KnowledgeStoreEventType;
  /** The payload without `occurredAt`, which the write sets. */
  payload: Record<string, unknown>;
}

/**
 * A store event draft, its ID derived from its type and `identity` (the payload by default) so a
 * repeat is the same event.
 */
function draft(
  storage: KnowledgeStoreStorage,
  type: KnowledgeStoreEventType,
  payload: Record<string, unknown>,
  identity: unknown = payload,
): EventDraftV20 | EventDraftV21 {
  const id = sha256(JSON.stringify([type, identity])).slice(7, 39);
  return {
    eventId: `evt_${id}`,
    projectId: storage.manifest.projectId,
    runId: `run_${id}`,
    sessionId: `ses_${id}`,
    type,
    schemaVersion: storeEventSchemaVersion(storage),
    occurredAt: String(payload.occurredAt),
    actor: { kind: "system" },
    policyVersion: sha256("lervo.knowledge-store.v1"),
    payload,
  } as EventDraftV20 | EventDraftV21;
}

/** Appends one store event, once: a repeat of the same identity is the same event. */
export function appendKnowledgeStoreEvent(
  storage: KnowledgeStoreStorage,
  type: KnowledgeStoreEventType,
  payload: Record<string, unknown>,
  identity?: unknown,
): string {
  const event = draft(storage, type, payload, identity);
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
  type:
    | "knowledge.rule.violation_observed"
    | "knowledge.migration.recorded"
    | "knowledge.store.merged"
    | "knowledge.action.checked"
    | "knowledge.delivery.acknowledged",
  payload: Record<string, unknown>,
  identity: unknown,
): string {
  requireWritable(storage);
  return appendKnowledgeStoreEvent(storage, type, payload, identity);
}

/**
 * Records that a derived write was refused before it reached the writer, such as a learned skill
 * whose name a user-owned repository skill already takes (`skill_name_taken`). The request ID
 * names the attempt, so recording it again is the same event.
 */
export function recordKnowledgeWriteFailure(
  storage: KnowledgeStoreStorage,
  input: {
    requestId: string;
    origin: "owner" | "lervo";
    failureCode: "skill_name_taken" | "content_invalid";
    retryable: boolean;
  },
  now: Date = new Date(),
): string {
  requireWritable(storage);
  return appendKnowledgeStoreEvent(
    storage,
    "knowledge.write.failed",
    {
      projectId: storage.manifest.projectId,
      ...input,
      occurredAt: now.toISOString(),
    },
    { requestId: input.requestId, failureCode: input.failureCode },
  );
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
  return appendKnowledgeStoreEvent(storage, event.type, {
    ...event.payload,
    occurredAt: now.toISOString(),
  });
}

/**
 * Applies one write to the store. Content goes to CAS first and is checked against the hash the
 * request names, so a version never points at bytes the store does not hold. Then the decision
 * is recorded: a new version, with any owner text a later owner statement replaced, or a failed write.
 */
export async function writeKnowledge(
  storage: KnowledgeStoreStorage,
  input: {
    request: KnowledgeWriteRequest;
    contents: ReadonlyMap<string, Uint8Array>;
    writer: KnowledgeWriter;
    now?: Date;
    /** Events the published version carries, recorded in one transaction with it. */
    withVersion?: (version: number) => readonly KnowledgeVersionEvent[];
  },
): Promise<KnowledgeWriteDecision> {
  requireWritable(storage);
  if (input.request.changes.some((change) => change.kind === "agent_memory"))
    requireMemoryWritable(storage);
  for (const change of input.request.changes) {
    if (change.contentHash === null) continue;
    const bytes = input.contents.get(change.contentHash);
    if (bytes === undefined || bytes.byteLength > MAXIMUM_ITEM_BYTES)
      throw new KnowledgeStoreError(
        "knowledge_content_invalid",
        `Item ${change.itemId} needs its content, at most ${MAXIMUM_ITEM_BYTES} bytes.`,
      );
    const stored = await storage.artifacts.put(bytes);
    if (stored.contentHash !== change.contentHash)
      throw new KnowledgeStoreError(
        "knowledge_content_invalid",
        `Item ${change.itemId}'s content does not match ${change.contentHash}.`,
      );
  }
  const ledger = readKnowledgeStore(storage);
  const decision = decideKnowledgeWrite(ledger, input.request, input.writer);
  const occurredAt = (input.now ?? new Date()).toISOString();
  switch (decision.outcome) {
    case "publish":
      // A later owner statement replacing another: recorded and resolved before it publishes, so
      // a retry after a crash in between finds the same events and publishes the same version.
      for (const superseded of decision.supersededOwnerItems) {
        const chosen =
          input.request.changes.find((change) => change.itemId === superseded.itemId)
            ?.contentHash ?? null;
        appendKnowledgeStoreEvent(storage, "knowledge.store.conflict.recorded", {
          projectId: storage.manifest.projectId,
          itemId: superseded.itemId,
          publishedVersion: ledger.version,
          requestId: input.request.requestId,
          baseVersion: input.request.baseVersion,
          afterRequestIds: [...input.request.afterRequestIds],
          proposedContentHash: chosen,
          occurredAt,
        });
        appendKnowledgeStoreEvent(storage, "knowledge.store.conflict.resolved", {
          projectId: storage.manifest.projectId,
          itemId: superseded.itemId,
          chosenContentHash: chosen,
          discardedContentHash: superseded.discardedContentHash,
          version: decision.version,
          occurredAt,
        });
      }
      {
        const events = [
          draft(storage, "knowledge.version.published", {
            projectId: storage.manifest.projectId,
            version: decision.version,
            manifestDigest: decision.manifestDigest,
            baseVersion: decision.baseVersion,
            requestId: input.request.requestId,
            writer: decision.writer,
            ruleSetDigest: decision.ruleSetDigest,
            itemChanges: decision.itemChanges,
            occurredAt,
          }),
          ...(input.withVersion?.(decision.version) ?? []).map((event) =>
            draft(storage, event.type, { ...event.payload, occurredAt }),
          ),
        ];
        // A version and the events it carries are one write: neither is recorded without the other.
        storage.events.transact((transaction) => {
          for (const event of events)
            if (!storage.events.get(event.eventId)) transaction.append(event);
        });
      }
      break;
    case "rejected":
      appendKnowledgeStoreEvent(storage, "knowledge.write.failed", {
        projectId: storage.manifest.projectId,
        requestId: input.request.requestId,
        origin: input.request.origin,
        failureCode: decision.failureCode,
        retryable: decision.failureCode === "base_superseded",
        occurredAt,
      });
      break;
    case "already_applied":
    case "unchanged":
      break;
  }
  return decision;
}

/** Reads an item's bytes by content hash, verified by CAS. */
export async function readKnowledgeContent(
  storage: KnowledgeStoreStorage,
  contentHash: string,
): Promise<Uint8Array> {
  const uri = `lervo-cas://sha256/${contentHash.slice("sha256:".length)}`;
  if (!(await storage.artifacts.has(uri)))
    throw new KnowledgeStoreError(
      "knowledge_content_missing",
      `The store has no content for ${contentHash}.`,
    );
  return storage.artifacts.get(uri);
}

export {
  recordKnowledgeDelivery,
  recordKnowledgeDeliveryObservation,
  type KnowledgeDeliveryObservation,
  type KnowledgeDeliveryRecord,
} from "./knowledge-store-delivery.js";
