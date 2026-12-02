// Moving a store between hosts without a Hub (knowledge-store.md "A host without a store" and
// "Merging histories"). Export writes the store's history and every content it names as one
// content-addressed bundle; import merges that history into this host's store item by item.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  foldKnowledgeStore,
  knowledgeItemHashAt,
  KNOWLEDGE_STORE_MIGRATION_BATCH,
  KNOWLEDGE_STORE_LEDGER_EVENT_TYPES,
  ownerKnowledgeKind,
  sha256,
  writableKnowledgeItemKind,
  type KnowledgeItemKind,
  type KnowledgeStoreEvent,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

import { documentProposalBlobHashes } from "./knowledge-store-document-proposal.js";
import {
  KnowledgeStoreError,
  readKnowledgeContent,
  readKnowledgeStore,
  recordKnowledgeStoreEvent,
  writeKnowledge,
} from "./knowledge-store.js";
import { knowledgeStoreIdentityKey } from "./knowledge-store-identity.js";
import { knowledgeStoreMigrationPhaseIdentity } from "./knowledge-store-migration-records.js";

const FORMAT = "lervo.knowledge-store-bundle";
const PAGE = 500;

export interface KnowledgeStoreBundle {
  format: typeof FORMAT;
  schemaVersion: 1;
  projectId: string;
  historyId: string;
  events: KnowledgeStoreEvent[];
  /** Every content the history names, base64 by content hash. */
  contents: Record<string, string>;
}

function ledgerEvents(storage: KnowledgeStoreStorage): KnowledgeStoreEvent[] {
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
  return events;
}

/** Every content hash a history names: each version's items and each migration plan document. */
function namedContents(ledger: KnowledgeStoreLedger): Set<string> {
  const hashes = new Set<string>();
  for (const version of ledger.versions)
    for (const change of version.itemChanges)
      if (change.contentHash !== null) hashes.add(change.contentHash);
  for (const record of ledger.migrations.values()) hashes.add(record.planDigest);
  return hashes;
}

/**
 * The store's complete history as one bundle, and its digest, which names it. The identity key is
 * not carried: imported commits keep their hash and key ID, and this host's key hashes new ones.
 */
export async function exportKnowledgeStore(
  storage: KnowledgeStoreStorage,
): Promise<{ bytes: Uint8Array; digest: string; versions: number }> {
  const events = ledgerEvents(storage);
  const ledger = foldKnowledgeStore(events);
  const contents: Record<string, string> = {};
  // A document proposal names its base and proposed bytes by hash; they travel with it.
  const named = new Set([
    ...namedContents(ledger),
    ...(await documentProposalBlobHashes(storage, ledger)),
  ]);
  for (const hash of [...named].sort())
    contents[hash] = Buffer.from(await readKnowledgeContent(storage, hash)).toString("base64");
  const bundle: KnowledgeStoreBundle = {
    format: FORMAT,
    schemaVersion: 1,
    projectId: storage.manifest.projectId,
    historyId: (await knowledgeStoreIdentityKey(storage.manifest.projectId)).historyId,
    events,
    contents,
  };
  const bytes = new TextEncoder().encode(canonicalJson(bundle));
  return { bytes, digest: sha256(bytes), versions: ledger.version };
}

function parseBundle(bytes: Uint8Array, projectId: string): KnowledgeStoreBundle {
  let bundle: KnowledgeStoreBundle;
  try {
    bundle = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)) as typeof bundle;
  } catch (error) {
    throw new Error("The knowledge store bundle is not JSON.", { cause: error });
  }
  if (
    bundle?.format !== FORMAT ||
    bundle.schemaVersion !== 1 ||
    !Array.isArray(bundle.events) ||
    typeof bundle.contents !== "object" ||
    bundle.contents === null ||
    typeof bundle.historyId !== "string"
  )
    throw new KnowledgeStoreError("knowledge_content_invalid", "The bundle is malformed.");
  if (bundle.projectId !== projectId)
    throw new KnowledgeStoreError(
      "knowledge_content_invalid",
      `The bundle holds project ${bundle.projectId}, not ${projectId}.`,
    );
  return bundle;
}

function chunks<T>(items: readonly T[]): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += KNOWLEDGE_STORE_MIGRATION_BATCH)
    result.push(items.slice(index, index + KNOWLEDGE_STORE_MIGRATION_BATCH));
  return result;
}

/** The number of leading versions both histories share, by manifest digest. */
function sharedVersions(ours: KnowledgeStoreLedger, theirs: KnowledgeStoreLedger): number {
  let shared = 0;
  while (
    shared < ours.versions.length &&
    shared < theirs.versions.length &&
    ours.versions[shared]!.manifestDigest === theirs.versions[shared]!.manifestDigest
  )
    shared += 1;
  return shared;
}

interface MergeChange {
  itemId: string;
  kind: KnowledgeItemKind;
  contentHash: string | null;
  conflict: boolean;
}

/**
 * Item by item: a change on their side only is taken; a rebuildable item both sides changed takes
 * theirs, the side received last; an owner rule both changed differently takes theirs too, as the
 * later owner statement in receipt order, and is reported as a conflict with the earlier text kept
 * in history (knowledge-store.md "Merging histories").
 */
export function knowledgeStoreMergeChanges(
  ours: KnowledgeStoreLedger,
  theirs: KnowledgeStoreLedger,
): { sharedVersion: number; changes: MergeChange[] } {
  const sharedVersion = sharedVersions(ours, theirs);
  const changes: MergeChange[] = [];
  for (const itemId of [...theirs.history.keys()].sort()) {
    const baseHash = knowledgeItemHashAt(theirs, itemId, sharedVersion);
    const theirHash = theirs.items.get(itemId)?.contentHash ?? null;
    const ourHash = ours.items.get(itemId)?.contentHash ?? null;
    if (theirHash === baseHash || theirHash === ourHash) continue;
    const kind =
      theirs.items.get(itemId)?.kind ??
      theirs.versions
        .flatMap((version) => version.itemChanges)
        .find((change) => change.itemId === itemId)!.kind;
    // Schema 21 reads any item kind but writes only known ones (ADR-0693 decision 6). A bundle from
    // a newer Lervo can hold a kind this writer cannot publish, so the import is refused with the
    // kind named, never partly applied: upgrade this host first, then import again.
    if (!writableKnowledgeItemKind(kind))
      throw new KnowledgeStoreError(
        "knowledge_content_invalid",
        `The bundle holds item ${itemId} of kind ${kind}, which this Lervo cannot write. Upgrade this host, then import again.`,
      );
    changes.push({
      itemId,
      kind,
      contentHash: theirHash,
      conflict: ourHash !== baseHash && ownerKnowledgeKind(kind),
    });
  }
  return { sharedVersion, changes };
}

export interface KnowledgeStoreImportResult {
  bundleDigest: string;
  /** Items taken from the bundle. */
  resolvedItemIds: string[];
  /** Owner rules both histories changed differently; the bundle's text is in effect. */
  conflictItemIds: string[];
  storeVersion: number;
  /** Migration phases the bundle carried that this store did not have. */
  migrationRecords: number;
}

/** Merges a bundle into this host's store. Importing the same bundle again changes nothing. */
export async function importKnowledgeStore(
  storage: KnowledgeStoreStorage,
  bytes: Uint8Array,
  now: Date = new Date(),
): Promise<KnowledgeStoreImportResult> {
  const bundleDigest = sha256(bytes);
  const bundle = parseBundle(bytes, storage.manifest.projectId);
  for (const [hash, encoded] of Object.entries(bundle.contents)) {
    const content = new Uint8Array(Buffer.from(encoded, "base64"));
    const stored = await storage.artifacts.put(content);
    if (stored.contentHash !== hash)
      throw new KnowledgeStoreError(
        "knowledge_content_invalid",
        `The bundle's content ${hash} does not match its bytes.`,
      );
  }
  const theirs = foldKnowledgeStore(bundle.events);
  const ours = readKnowledgeStore(storage);
  const { sharedVersion, changes } = knowledgeStoreMergeChanges(ours, theirs);
  const ourHistory = (await knowledgeStoreIdentityKey(storage.manifest.projectId)).historyId;
  // Owner rules are written as owner statements based on the shared version, so the writer's own
  // conflict rule puts the bundle's text in effect and records the replaced text as a conflict.
  // Everything else is rebuildable and applies on the current version.
  const owner = changes.filter((change) => ownerKnowledgeKind(change.kind));
  const rebuildable = changes.filter((change) => !ownerKnowledgeKind(change.kind));
  const batches = [
    ...chunks(owner).map((batch) => ({ batch, origin: "owner" as const })),
    ...chunks(rebuildable).map((batch) => ({ batch, origin: "lervo" as const })),
  ];
  for (const [index, { batch, origin }] of batches.entries()) {
    const contents = new Map<string, Uint8Array>();
    for (const change of batch)
      if (change.contentHash !== null)
        contents.set(change.contentHash, await readKnowledgeContent(storage, change.contentHash));
    const decision = await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${sha256(`${bundleDigest}:${index}`).slice(7, 31)}`,
        origin,
        baseVersion:
          origin === "owner"
            ? Math.min(sharedVersion, readKnowledgeStore(storage).version)
            : readKnowledgeStore(storage).version,
        afterRequestIds: [],
        changes: batch.map(({ itemId, kind, contentHash }) => ({ itemId, kind, contentHash })),
      },
      contents,
      writer: "local",
      now,
    });
    if (decision.outcome === "rejected")
      throw new KnowledgeStoreError(
        "knowledge_content_invalid",
        `Merge batch ${index} was refused (${decision.failureCode}).`,
      );
    if (bundle.historyId !== ourHistory)
      recordKnowledgeStoreEvent(
        storage,
        "knowledge.store.merged",
        {
          projectId: storage.manifest.projectId,
          fromHistories: [ourHistory, bundle.historyId].sort(),
          resolvedItems: batch.filter((change) => !change.conflict).map((change) => change.itemId),
          conflictItems: batch.filter((change) => change.conflict).map((change) => change.itemId),
          occurredAt: now.toISOString(),
        },
        { bundleDigest, batch: index },
      );
  }
  // Each phase keeps the identity its own store gave it, its cycle counted in bundle order, so a
  // phase this store already holds is the same event and is not recorded twice.
  let migrationRecords = 0;
  const restoresSeen = new Map<string, number>();
  for (const event of bundle.events) {
    if (event.type !== "knowledge.migration.recorded") continue;
    const { planId, phase } = event.payload;
    const cycle = restoresSeen.get(planId) ?? 0;
    if (phase === "restored") restoresSeen.set(planId, cycle + 1);
    const before = storage.events.list({ types: ["knowledge.migration.recorded"] }).length;
    recordKnowledgeStoreEvent(
      storage,
      "knowledge.migration.recorded",
      { projectId: storage.manifest.projectId, ...event.payload },
      knowledgeStoreMigrationPhaseIdentity({ planId, phase, cycle, checks: event.payload.checks }),
    );
    if (storage.events.list({ types: ["knowledge.migration.recorded"] }).length > before)
      migrationRecords += 1;
  }
  return {
    bundleDigest,
    resolvedItemIds: changes.filter((change) => !change.conflict).map((change) => change.itemId),
    conflictItemIds: changes.filter((change) => change.conflict).map((change) => change.itemId),
    storeVersion: readKnowledgeStore(storage).version,
    migrationRecords,
  };
}
