import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  decideKnowledgeWrite,
  foldKnowledgeStore,
  foldKnowledgeStoreOnto,
  knowledgeAuthority,
  KNOWLEDGE_STORE_LEDGER_EVENT_TYPES,
  type KnowledgeStoreEvent,
  type KnowledgeStoreLedger,
  type KnowledgeWriteDecision,
  type KnowledgeWriteRequest,
  type KnowledgeWriter,
} from "@lervo/repository-knowledge";

import type * as eventIdentity from "./knowledge-store-event-identity.js";
import { draft, type KnowledgeVersionEvent, type StoreDraft } from "./knowledge-store-events.js";
import { readLedgerFoldFile, writeLedgerFoldFile } from "./knowledge-store-fold-file.js";
import { storeMemo } from "./knowledge-store-memo.js";
import {
  KnowledgeStoreError,
  requireMemoryWritable,
  requireWritable,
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

export {
  appendKnowledgeStoreEvent,
  recordKnowledgeStoreEvent,
  recordKnowledgeWriteFailure,
  recordMissingKnowledgeVersionEvent,
  type KnowledgeStoreEventType,
  type KnowledgeVersionEvent,
} from "./knowledge-store-events.js";

import { rebuildRepositoryRuleSetAfterWrite } from "./repository-rule-set-file.js";

const PAGE = 500;
/**
 * How many ledger events a fold folds on past the fold kept beside the store before it replaces
 * that one. A new process folds at most these from the store, and a write of the fold, which costs
 * about what folding as many events does, comes once per that many.
 */
const FOLD_FILE_EVENTS = 256;
const MAXIMUM_ITEM_BYTES = 64 * 1024;

/** The store's ledger: its ledger events folded in sequence order, read in bounded pages. */
export function readKnowledgeStore(storage: KnowledgeStoreStorage): KnowledgeStoreLedger {
  return readLedgerFold(storage).ledger;
}

/**
 * A fold of a store's ledger events up to the one at `seq`. Its hash chains every event before it,
 * so the store holds that event with that hash only while it holds the history the fold read.
 */
interface LedgerFold {
  ledger: KnowledgeStoreLedger;
  seq: number;
  eventHash: string | null;
  /** The ledger events folded since the fold kept beside the store, or since the start. */
  unkept: number;
}

/**
 * The ledger each store last folded, kept across the store's opens (pli_95283bb6). A read folds
 * only the ledger events after it onto it, so a tool hook's delivery folds nothing while the store
 * does not move (pli_2936fbd1), and a read after a write folds that write, not the store's whole
 * history again (pli_1592bd40). `foldOn` checks the fold against the store it reads, so a fold
 * another open of the same directory kept is used only while that store still holds its history.
 */
const folded = storeMemo<LedgerFold>();

/**
 * The ledger up to the store's newest ledger event, folded on from the store's last fold: the one
 * this process kept, else the one kept beside the store (pli_6867c925), else none. A new process,
 * as each Git-hook gate is, then folds only what came since the fold beside the store, not the
 * store's whole history. That fold is replaced once a read folds `FOLD_FILE_EVENTS` past it.
 */
function readLedgerFold(storage: KnowledgeStoreStorage): LedgerFold {
  const known = folded.get(storage) ?? keptBeside(storage);
  let read =
    (known === undefined ? null : foldOn(storage, known)) ??
    foldOn(storage, { ledger: foldKnowledgeStore([]), seq: 0, eventHash: null, unkept: 0 })!;
  if (
    read.unkept >= FOLD_FILE_EVENTS &&
    storage.directory !== undefined &&
    writeLedgerFoldFile(storage.directory, read)
  )
    read = { ...read, unkept: 0 };
  folded.set(storage, read);
  return read;
}

/** The fold kept beside a store with a directory, which `foldOn` checks against the store. */
function keptBeside(storage: KnowledgeStoreStorage): LedgerFold | undefined {
  const kept = storage.directory === undefined ? null : readLedgerFoldFile(storage.directory);
  return kept === null ? undefined : { ...kept, unkept: 0 };
}

/**
 * `from` with the ledger events after it folded on, `from` itself when there are none, or `null`
 * when the store no longer holds the event `from` ends at with its hash: the history `from` read is
 * then gone, and the fold reads from the start again. A read inside a transaction folds its appends,
 * and a rollback removes them. A later write can then append an event with the lost one's content,
 * and so its content-derived ID, at its sequence, after a different event in the place of another
 * lost one; only the hash, which chains that different event, tells them apart (Orin, #1392). The
 * first page starts at the event `from` ends at, so the check costs no query of its own.
 */
function foldOn(storage: KnowledgeStoreStorage, from: LedgerFold): LedgerFold | null {
  const list = (afterSeq: number) =>
    storage.events.list({ afterSeq, limit: PAGE, types: KNOWLEDGE_STORE_LEDGER_EVENT_TYPES });
  let page = list(Math.max(from.seq - 1, 0));
  let full = page.length === PAGE;
  if (from.seq > 0) {
    const last = page.shift();
    if (last?.seq !== from.seq || last.eventHash !== from.eventHash) return null;
  }
  const events: KnowledgeStoreEvent[] = [];
  let { seq, eventHash } = from;
  for (;;) {
    for (const event of page) {
      events.push({ type: event.type, payload: event.payload } as KnowledgeStoreEvent);
      seq = event.seq;
      eventHash = event.eventHash;
    }
    if (!full) break;
    page = list(seq);
    full = page.length === PAGE;
  }
  if (events.length === 0) return from;
  return {
    ledger: foldKnowledgeStoreOnto(from.ledger, events),
    seq,
    eventHash,
    unkept: from.unkept + events.length,
  };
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
  readLedgerFold(storage);
  return storage.events.transact((transaction) =>
    decide(readKnowledgeStore(storage), (event) => {
      if (!storage.events.get(event.eventId)) transaction.append(event);
    }),
  );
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
  type KnowledgeMemorySelectionTime,
} from "./knowledge-store-delivery.js";
