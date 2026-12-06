import type { EventDraftV20, EventDraftV21, EventDraftV23 } from "@lervo/event-contract";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  decideKnowledgeWrite,
  foldKnowledgeStore,
  knowledgeAuthority,
  KNOWLEDGE_STORE_LEDGER_EVENT_TYPES,
  sha256,
  type KnowledgeStoreEvent,
  type KnowledgeStoreLedger,
  type KnowledgeWriteDecision,
  type KnowledgeWriteRequest,
  type KnowledgeWriter,
} from "@lervo/repository-knowledge";

import * as eventIdentity from "./knowledge-store-event-identity.js";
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
  LAUNCH_DELIVERY_EVENT_SCHEMA_VERSION,
  launchDeliveryWritable,
} from "./knowledge-store-writability.js";

import { rebuildRepositoryRuleSetAfterWrite } from "./repository-rule-set-file.js";

const PAGE = 500;
const MAXIMUM_ITEM_BYTES = 64 * 1024;

/** Reads every store event in sequence order and folds it; bounded pages, no whole-log read. */
export function readKnowledgeStore(storage: KnowledgeStoreStorage): KnowledgeStoreLedger {
  return readKnowledgeStoreAndSeq(storage).ledger;
}

/**
 * The ledger each open store last folded, with the sequence of its last ledger event. A store
 * folds again only once a later ledger event exists, so a tool hook's delivery replays the ledger
 * once however many of its reads ask (pli_2936fbd1). A closed store drops its entry with itself.
 * It holds only because no read follows an append in the same transaction: a fold taken then and
 * rolled back would keep a sequence the next write reuses.
 */
const folded = new WeakMap<KnowledgeStoreStorage, { ledger: KnowledgeStoreLedger; seq: number }>();

/** Whether a ledger event came after `seq`: one bounded query, read under the store's lock too. */
function ledgerMovedSince(storage: KnowledgeStoreStorage, seq: number): boolean {
  return (
    storage.events.list({ afterSeq: seq, limit: 1, types: KNOWLEDGE_STORE_LEDGER_EVENT_TYPES })
      .length > 0
  );
}

/** The ledger with the sequence of the last event it folds. */
function readKnowledgeStoreAndSeq(storage: KnowledgeStoreStorage): {
  ledger: KnowledgeStoreLedger;
  seq: number;
} {
  const known = folded.get(storage);
  if (known !== undefined && !ledgerMovedSince(storage, known.seq)) return known;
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
    afterSeq = page.at(-1)?.seq ?? afterSeq;
    if (page.length < PAGE) break;
  }
  const read = { ledger: foldKnowledgeStore(events), seq: afterSeq };
  folded.set(storage, read);
  return read;
}

/**
 * Runs `decide` on the newest ledger under the store's write lock, so no other process publishes
 * between what it decides on and what it records. The ledger is folded before the lock, and under
 * it only a ledger event that came since folds again, which keeps the lock short.
 */
function decideUnderLock<T>(
  storage: KnowledgeStoreStorage,
  decide: (ledger: KnowledgeStoreLedger, append: (event: StoreDraft) => void) => T,
): T {
  readKnowledgeStoreAndSeq(storage);
  return storage.events.transact((transaction) =>
    decide(readKnowledgeStore(storage), (event) => {
      if (!storage.events.get(event.eventId)) transaction.append(event);
    }),
  );
}

export type KnowledgeStoreEventType = Extract<EventDraftV23["type"], `knowledge.${string}`>;

type StoreDraft = EventDraftV20 | EventDraftV21 | EventDraftV23;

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
}

/**
 * A store event draft, its ID derived from its type and `identity` (the payload by default) so a
 * repeat is the same event. An event type a later schema adds names that schema; any other is
 * written at the store's own.
 */
function draft(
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
 * Records one store event only while the store is still at `version`; `null` when it moved, and
 * nothing is recorded. The comparison and the record are one write, so no version can land between.
 */
export function recordKnowledgeStoreEventAtVersion(
  storage: KnowledgeStoreStorage,
  version: number,
  type: eventIdentity.VersionlessKnowledgeStoreEventType,
  payload: Record<string, unknown>,
  identity: unknown,
): string | null {
  requireWritable(storage);
  return decideUnderLock(storage, (ledger, append) => {
    if (ledger.version !== version) return null;
    const event = draft(storage, type, payload, identity);
    append(event);
    return event.eventId;
  });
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
    /**
     * The write counts only while the store holds this repository's knowledge, such as an owner
     * rule. After a restore no reader would see it, so it is refused and its author tries again.
     */
    whileStoreAuthority?: boolean;
    /**
     * The write counts only while each named item still holds this content (`null`: absent) under
     * the lock. A write that settles what its author read must not remove what another writer put
     * there since, so it is refused and its author reads again.
     */
    whileItemsHold?: ReadonlyMap<string, string | null>;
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
  const decision = await decideUnderLock(storage, (ledger, append) => {
    if (
      input.whileStoreAuthority === true &&
      knowledgeAuthority(ledger, storage.manifest.projectId) !== "store"
    )
      throw new KnowledgeStoreError(
        "knowledge_write_raced",
        "This repository's knowledge left the store before the write; nothing was stored, and it is tried again where the knowledge is now.",
      );
    for (const [itemId, contentHash] of input.whileItemsHold ?? [])
      if ((ledger.items.get(itemId)?.contentHash ?? null) !== contentHash)
        throw new KnowledgeStoreError(
          "knowledge_write_raced",
          `Item ${itemId} changed after it was read; nothing was stored.`,
        );
    const decision = decideKnowledgeWrite(ledger, input.request, input.writer);
    for (const event of decisionEvents(storage, ledger, decision, input)) append(event);
    return decision;
  });
  // ADR-0719: a version that changed the rules rebuilds their delivery text once, here.
  if (decision.outcome === "publish")
    await rebuildRepositoryRuleSetAfterWrite(storage, decision.itemChanges);
  return decision;
}

/** What a decision records: a version and what it carries, a failed write, or nothing. */
function decisionEvents(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  decision: KnowledgeWriteDecision,
  input: Pick<Parameters<typeof writeKnowledge>[1], "request" | "now" | "withVersion">,
): StoreDraft[] {
  const projectId = storage.manifest.projectId;
  const occurredAt = (input.now ?? new Date()).toISOString();
  switch (decision.outcome) {
    case "publish":
      return [
        // A later owner statement replacing another: recorded and resolved with the version.
        ...decision.supersededOwnerItems.flatMap((superseded) => {
          const chosen =
            input.request.changes.find((change) => change.itemId === superseded.itemId)
              ?.contentHash ?? null;
          return [
            draft(storage, "knowledge.store.conflict.recorded", {
              projectId,
              itemId: superseded.itemId,
              publishedVersion: ledger.version,
              requestId: input.request.requestId,
              baseVersion: input.request.baseVersion,
              afterRequestIds: [...input.request.afterRequestIds],
              proposedContentHash: chosen,
              occurredAt,
            }),
            draft(storage, "knowledge.store.conflict.resolved", {
              projectId,
              itemId: superseded.itemId,
              chosenContentHash: chosen,
              discardedContentHash: superseded.discardedContentHash,
              version: decision.version,
              occurredAt,
            }),
          ];
        }),
        draft(storage, "knowledge.version.published", {
          projectId,
          version: decision.version,
          manifestDigest: decision.manifestDigest,
          baseVersion: decision.baseVersion,
          requestId: input.request.requestId,
          writer: decision.writer,
          ruleSetDigest: decision.ruleSetDigest,
          itemChanges: decision.itemChanges,
          occurredAt,
        }),
        // A version and the events it carries are one write: neither is recorded without the other.
        ...(input.withVersion?.(decision.version) ?? []).map((event) => {
          const payload = { ...event.payload, occurredAt };
          return draft(storage, event.type, payload, event.identity ?? payload);
        }),
      ];
    case "rejected":
      return [
        draft(storage, "knowledge.write.failed", {
          projectId,
          requestId: input.request.requestId,
          origin: input.request.origin,
          failureCode: decision.failureCode,
          retryable: decision.failureCode === "base_superseded",
          occurredAt,
        }),
      ];
    case "already_applied":
    case "unchanged":
      return [];
  }
}

/** Reads an item's bytes by content hash, verified by CAS. */
export async function readKnowledgeContent(
  storage: KnowledgeStoreStorage,
  contentHash: string,
): Promise<Uint8Array> {
  const uri = `lervo-cas://sha256/${contentHash.slice("sha256:".length)}`;
  // One read on the path every tool call's delivery takes: `has` reads and verifies the object
  // as `get` does, so asking it first read every rule and profile twice. Only a failed read asks
  // whether the object is there, so a missing one is still told apart from a damaged one.
  try {
    return await storage.artifacts.get(uri);
  } catch (error) {
    if (await storage.artifacts.has(uri).catch(() => true)) throw error;
    throw new KnowledgeStoreError(
      "knowledge_content_missing",
      `The store has no content for ${contentHash}.`,
      { cause: error },
    );
  }
}

export {
  recordKnowledgeDelivery,
  recordKnowledgeDeliveryObservation,
  type KnowledgeDeliveryObservation,
  type KnowledgeDeliveryRecord,
} from "./knowledge-store-delivery.js";
