import type { EventDraftV20 } from "@lervo/event-contract";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  decideKnowledgeWrite,
  foldKnowledgeStore,
  knowledgeAuthority,
  knowledgeRuleSetDigest,
  KNOWLEDGE_STORE_LEDGER_EVENT_TYPES,
  sha256,
  type KnowledgeStoreEvent,
  type KnowledgeStoreLedger,
  type KnowledgeWriteDecision,
  type KnowledgeWriteRequest,
  type KnowledgeWriter,
} from "@lervo/repository-knowledge";

/**
 * ADR-0687 events are read by every release that knows event schema 19, and written only at schema
 * 20 once a repository activates that writer. Schema 19 stays frozen as shipped in 0.76.0, so a
 * 0.76.0 reader never meets a field it refuses; it blocks activating 20 instead.
 */
export const KNOWLEDGE_STORE_EVENT_SCHEMA_VERSION = 20;
const PAGE = 500;
const MAXIMUM_ITEM_BYTES = 64 * 1024;

export type KnowledgeStoreErrorCode =
  | "knowledge_store_inactive"
  | "knowledge_content_invalid"
  | "knowledge_content_missing"
  | "knowledge_acknowledgement_invalid"
  | "knowledge_rule_missing"
  | "knowledge_rule_change_refused";

export class KnowledgeStoreError extends Error {
  constructor(
    readonly code: KnowledgeStoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "KnowledgeStoreError";
  }
}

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

/** Whether this repository's writer records knowledge store events (schema 20) yet. */
export function knowledgeStoreWritable(storage: KnowledgeStoreStorage): boolean {
  return (storage.writableEventSchemaVersion ?? 1) >= KNOWLEDGE_STORE_EVENT_SCHEMA_VERSION;
}

/**
 * Where an owner rule captured in this checkout goes (product owner, 2026-12-01). Two clones of a
 * project on one host share its store but each activates its own event writer. Once the project's
 * authority is `store`, a clone whose writer is older than schema 20 can write neither the store
 * nor its own rule files, which no store reader reads. Its captured rule is therefore held in its
 * capture queue, with attention that the rule applies after an upgrade, and retried once the
 * follower activates schema 20 there. Nothing is dropped and nothing goes where no one reads it.
 */
export type KnowledgeOwnerWriteRoute =
  | { route: "repository" }
  | { route: "store" }
  | {
      route: "held";
      reason: "knowledge_writer_upgrade_pending";
      writableEventSchemaVersion: number;
    };

export function knowledgeOwnerWriteRoute(storage: KnowledgeStoreStorage): KnowledgeOwnerWriteRoute {
  if (knowledgeAuthority(readKnowledgeStore(storage), storage.manifest.projectId) === "repository")
    return { route: "repository" };
  if (knowledgeStoreWritable(storage)) return { route: "store" };
  return {
    route: "held",
    reason: "knowledge_writer_upgrade_pending",
    writableEventSchemaVersion: storage.writableEventSchemaVersion ?? 1,
  };
}

function requireWritable(storage: KnowledgeStoreStorage): void {
  if (!knowledgeStoreWritable(storage))
    throw new KnowledgeStoreError(
      "knowledge_store_inactive",
      "The knowledge store writes event schema 20, which this repository activates once every reader supports it (`lervo upgrade`).",
    );
}

export type KnowledgeStoreEventType = Extract<EventDraftV20["type"], `knowledge.${string}`>;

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
): EventDraftV20 {
  const id = sha256(JSON.stringify([type, identity])).slice(7, 39);
  return {
    eventId: `evt_${id}`,
    projectId: storage.manifest.projectId,
    runId: `run_${id}`,
    sessionId: `ses_${id}`,
    type,
    schemaVersion: KNOWLEDGE_STORE_EVENT_SCHEMA_VERSION,
    occurredAt: String(payload.occurredAt),
    actor: { kind: "system" },
    policyVersion: sha256("lervo.knowledge-store.v1"),
    payload,
  } as EventDraftV20;
}

function append(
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
 * Records one store event that names no version: an observed violation, or a checked action.
 * `identity` names the observation, so observing it again is the same event.
 */
export function recordKnowledgeStoreEvent(
  storage: KnowledgeStoreStorage,
  type: "knowledge.rule.violation_observed" | "knowledge.action.checked",
  payload: Record<string, unknown>,
  identity: unknown,
): string {
  requireWritable(storage);
  return append(storage, type, payload, identity);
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
  return append(storage, event.type, { ...event.payload, occurredAt: now.toISOString() });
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
        append(storage, "knowledge.store.conflict.recorded", {
          projectId: storage.manifest.projectId,
          itemId: superseded.itemId,
          publishedVersion: ledger.version,
          requestId: input.request.requestId,
          baseVersion: input.request.baseVersion,
          afterRequestIds: [...input.request.afterRequestIds],
          proposedContentHash: chosen,
          occurredAt,
        });
        append(storage, "knowledge.store.conflict.resolved", {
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
      append(storage, "knowledge.write.failed", {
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

/**
 * Records that a session saw a version. The acknowledgement keeps that version's rule-set digest;
 * the gate compares digests, so a later version with the same rule text holds nothing. While the
 * repository holds its rules, the store's versions carry none of them: the acknowledgement keeps
 * the digest of the checkout's rule files, which delivery named, as `checkoutRuleSetDigest`.
 */
export function acknowledgeKnowledge(
  storage: KnowledgeStoreStorage,
  input: {
    sessionDigest: string;
    agentId: string;
    version: number;
    appliedRuleIds: readonly string[];
    /** The digest of the rules the session's checkout delivers now. */
    checkoutRuleSetDigest: string;
    now?: Date;
  },
): { version: number; ruleSetDigest: string } {
  requireWritable(storage);
  const ledger = readKnowledgeStore(storage);
  if (!Number.isInteger(input.version) || input.version < 0 || input.version > ledger.version)
    throw new KnowledgeStoreError(
      "knowledge_acknowledgement_invalid",
      `Version ${input.version} does not exist; the store is at version ${ledger.version}.`,
    );
  // Version 0 is the empty store: no owner rules.
  const ruleSetDigest =
    knowledgeAuthority(ledger, storage.manifest.projectId) === "repository"
      ? input.checkoutRuleSetDigest
      : (ledger.versions[input.version - 1]?.ruleSetDigest ?? knowledgeRuleSetDigest([]));
  append(storage, "knowledge.delivery.acknowledged", {
    sessionDigest: input.sessionDigest,
    agentId: input.agentId,
    version: input.version,
    ruleSetDigest,
    appliedRuleIds: [...new Set(input.appliedRuleIds)].sort(),
    occurredAt: (input.now ?? new Date()).toISOString(),
  });
  return { version: input.version, ruleSetDigest };
}

/** One delivery to an agent session, as `knowledge.delivery.recorded` keeps it (delivery). */
export interface KnowledgeDeliveryRecord {
  sessionDigest: string;
  /** The Lervo agent the session runs as; `null` for a session no agent identity names. */
  agentId: string | null;
  /** The adapter whose hook delivered, such as `claude`. */
  adapter: string;
  turnDigest: string;
  version: number;
  trigger: "session_start" | "prompt" | "tool_call" | "gate";
  /** Whether the call was refused with the rules as its reason. */
  decision: "context" | "deny";
  selectedRuleIds: readonly string[];
  loadedRuleIds: readonly string[];
  omittedRules: readonly { itemId: string; reason: "character_limit" | "not_applicable" }[];
  outputCharacters: number;
}

/**
 * Records what one delivery selected, loaded, and omitted. A delivery that chose nothing is not
 * recorded; a turn without a record has an unknown delivery, never a delivered one.
 */
export function recordKnowledgeDelivery(
  storage: KnowledgeStoreStorage,
  delivery: KnowledgeDeliveryRecord,
  now: Date = new Date(),
): string {
  requireWritable(storage);
  return append(storage, "knowledge.delivery.recorded", {
    ...delivery,
    selectedRuleIds: [...new Set(delivery.selectedRuleIds)],
    loadedRuleIds: [...new Set(delivery.loadedRuleIds)],
    omittedRules: delivery.omittedRules.map((rule) => ({ ...rule })),
    occurredAt: now.toISOString(),
  });
}

/** What the provider's transcript showed of one delivery (delivery, "Observing injection and use"). */
export interface KnowledgeDeliveryObservation {
  sessionDigest: string;
  turnDigest: string;
  version: number;
  /** Loaded rules whose delivered text the transcript shows the model received whole. */
  observedRuleIds: readonly string[];
  /** Loaded rules the transcript does not show, or whose text changed since. */
  unknownRuleIds: readonly string[];
}

/**
 * Records `knowledge.delivery.observed` from adapter evidence only: the delivered text in the
 * provider's own transcript as context the model received. Absence means injection is unknown.
 */
export function recordKnowledgeDeliveryObservation(
  storage: KnowledgeStoreStorage,
  observation: KnowledgeDeliveryObservation,
  now: Date = new Date(),
): string {
  requireWritable(storage);
  return append(storage, "knowledge.delivery.observed", {
    ...observation,
    observedRuleIds: [...new Set(observation.observedRuleIds)].sort(),
    unknownRuleIds: [...new Set(observation.unknownRuleIds)].sort(),
    evidence: "provider_transcript_match",
    occurredAt: now.toISOString(),
  });
}
