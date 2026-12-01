// Harvest: the only writer of convergence results to the store (knowledge-store.md "Convergence
// under store authority"). What convergence changed in its view, and verified there through its
// own lint and suites before it settled, becomes store items, their paths, and document proposals,
// in versions of at most 200 changes that never split an atomic effect. Nothing is written to the
// checkout. A skipped path is recorded for attention, once per path and content.
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";

import { loadDocumentRegistry } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  assertNoKnowledgeMaterializationTransaction,
  canonicalJson,
  sha256,
  type KnowledgeItemKind,
} from "@lervo/repository-knowledge";

import {
  checkoutDigest,
  documentProposalEventId,
  documentProposalItemId,
  encodeDocumentProposal,
  readDocumentProposals,
  type DocumentProposal,
  type DocumentProposalKind,
  type StoredDocumentProposal,
} from "./knowledge-store-document-proposal.js";
import { encodeKnowledgePath, knowledgePathItemId } from "./knowledge-store-item-paths.js";
import { readKnowledgeAliases } from "./knowledge-store-migration-aliases.js";
import {
  readKnowledgeStore,
  writeKnowledge,
  type KnowledgeVersionEvent,
} from "./knowledge-store.js";
import {
  knowledgeStoreViewDisposition,
  knowledgeStoreViewGroups,
  normalizationGroup,
  type KnowledgeStoreViewSkipReason,
} from "./knowledge-store-view-classify.js";
import { committedFiles, viewChangedPaths } from "./knowledge-store-view-git.js";
import {
  readKnowledgeStoreViewRegistration,
  type KnowledgeStoreViewLocation,
} from "./knowledge-store-view-location.js";
import { recordKnowledgeStoreViewSkips } from "./knowledge-store-view-skips.js";

/** The schema `knowledge_path` items and `canonicalization` proposals take. */
export const KNOWLEDGE_STORE_VIEW_WRITER_SCHEMA = 21;
const MAXIMUM_ITEM_BYTES = 64 * 1024;
const MAXIMUM_CHANGES_PER_VERSION = 200;

export type KnowledgeStoreViewHarvest =
  | { status: "unchanged" | "busy" }
  | { status: "held"; reason: "knowledge_writer_upgrade_pending" | "base_superseded" }
  | { status: "stored"; versions: number; items: number; proposals: number; skipped: number };

interface Planned {
  changes: { itemId: string; kind: KnowledgeItemKind; contentHash: string | null }[];
  contents: Map<string, Uint8Array>;
  events: KnowledgeVersionEvent[];
  items: number;
  proposals: number;
}

async function viewBytes(
  viewRoot: string,
  path: string,
): Promise<Uint8Array | null | "unsupported"> {
  const stats = await lstat(join(viewRoot, path)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (stats === null) return null;
  return stats.isFile() ? readFile(join(viewRoot, path)) : "unsupported";
}

function emptyPlan(): Planned {
  return { changes: [], contents: new Map(), events: [], items: 0, proposals: 0 };
}

/** One group's item and proposal changes, or the reason it is skipped whole. */
async function planGroup(input: {
  group: readonly string[];
  changed: ReadonlyMap<string, Uint8Array | null>;
  committed: ReadonlyMap<string, Uint8Array>;
  ownership: ReadonlyMap<string, string>;
  aliases: ReadonlyMap<string, string>;
  existing: ReadonlyMap<string, StoredDocumentProposal>;
  superseded: (path: string, baseHash: string | null) => StoredDocumentProposal[];
  stored: (itemId: string) => boolean;
  storage: KnowledgeStoreStorage;
  checkout: string;
}): Promise<{ plan: Planned } | { skip: KnowledgeStoreViewSkipReason; at: string }> {
  const plan = emptyPlan();
  const kind: DocumentProposalKind = normalizationGroup(input.group)
    ? "normalization"
    : "canonicalization";
  for (const path of input.group) {
    const bytes = input.changed.get(path)!;
    const disposition = knowledgeStoreViewDisposition(path, input.ownership.get(path) ?? null);
    if (disposition.to === "skip") return { skip: disposition.reason, at: path };
    if (disposition.to === "item") {
      if (bytes !== null && bytes.byteLength > MAXIMUM_ITEM_BYTES)
        return { skip: "knowledge_store_view_item_too_large", at: path };
      const contentHash = bytes === null ? null : sha256(bytes);
      if (bytes !== null) plan.contents.set(contentHash!, bytes);
      if (bytes !== null || input.stored(disposition.itemId))
        plan.changes.push({ itemId: disposition.itemId, kind: disposition.kind, contentHash });
      // An imported item keeps its alias; any other item carries its path beside it.
      if (input.aliases.get(path) !== disposition.itemId) {
        const record = encodeKnowledgePath({ schemaVersion: 1, itemId: disposition.itemId, path });
        const recordHash = sha256(record);
        const pathItemId = knowledgePathItemId(disposition.itemId);
        if (bytes !== null) plan.contents.set(recordHash, record);
        if (bytes !== null || input.stored(pathItemId))
          plan.changes.push({
            itemId: pathItemId,
            kind: "knowledge_path",
            contentHash: bytes === null ? null : recordHash,
          });
      }
      plan.items += 1;
      continue;
    }
    const base = input.committed.get(path) ?? null;
    const baseHash = base === null ? null : sha256(base);
    const contentHash = bytes === null ? null : sha256(bytes);
    const itemId = documentProposalItemId(path, baseHash);
    const previous = input.existing.get(itemId);
    for (const stale of input.superseded(path, baseHash))
      plan.changes.push({ itemId: stale.itemId, kind: "document_proposal", contentHash: null });
    if (contentHash === baseHash) {
      // Convergence returned the document to its committed bytes: nothing is proposed any more.
      if (previous !== undefined)
        plan.changes.push({ itemId, kind: "document_proposal", contentHash: null });
      continue;
    }
    const proposal: DocumentProposal = {
      schemaVersion: 1,
      path,
      baseHash,
      contentHash,
      checkoutDigest: input.checkout,
      kinds: [...new Set([...(previous?.kinds ?? []), kind])],
    };
    const encoded = encodeDocumentProposal(proposal);
    if (previous?.itemContentHash === sha256(encoded)) continue;
    // The document bytes live in the store's CAS beside the proposal, and travel with an export.
    for (const document of [base, bytes])
      if (document !== null) await input.storage.artifacts.put(document);
    plan.contents.set(sha256(encoded), encoded);
    plan.changes.push({ itemId, kind: "document_proposal", contentHash: sha256(encoded) });
    plan.events.push({
      type: "knowledge.proposal.recorded",
      payload: {
        projectId: input.storage.manifest.projectId,
        proposalId: documentProposalEventId(itemId),
        documentPathDigest: sha256(path),
        kind,
        state: "stored",
      },
    });
    plan.proposals += 1;
  }
  return { plan };
}

function batches(plans: readonly Planned[]): Planned[] {
  const out: Planned[] = [];
  for (const plan of plans) {
    const last = out.at(-1);
    if (
      last === undefined ||
      last.changes.length + plan.changes.length > MAXIMUM_CHANGES_PER_VERSION
    )
      out.push({ ...emptyPlan(), contents: new Map() });
    const target = out.at(-1)!;
    target.changes.push(...plan.changes);
    for (const [hash, bytes] of plan.contents) target.contents.set(hash, bytes);
    target.events.push(...plan.events);
    target.items += plan.items;
    target.proposals += plan.proposals;
  }
  return out.filter((plan) => plan.changes.length > 0);
}

/** Carries the view's verified changes since its base into the store. */
export async function harvestKnowledgeStoreView(input: {
  location: KnowledgeStoreViewLocation;
  storage: KnowledgeStoreStorage;
  now: () => Date;
}): Promise<KnowledgeStoreViewHarvest> {
  const { location, storage } = input;
  const registration = await readKnowledgeStoreViewRegistration(location);
  if (registration?.baseCommit == null) return { status: "unchanged" };
  try {
    // An effect still in flight is neither verified nor settled; it is harvested next turn.
    await assertNoKnowledgeMaterializationTransaction({ repositoryRoot: location.viewRoot });
  } catch {
    return { status: "busy" };
  }
  const paths = await viewChangedPaths(location.viewRoot, registration.baseCommit);
  if (paths.length === 0) return { status: "unchanged" };
  if ((storage.writableEventSchemaVersion ?? 1) < KNOWLEDGE_STORE_VIEW_WRITER_SCHEMA)
    return { status: "held", reason: "knowledge_writer_upgrade_pending" };
  const changed = new Map<string, Uint8Array | null>();
  const skipped: {
    path: string;
    contentHash: string | null;
    reason: KnowledgeStoreViewSkipReason;
  }[] = [];
  for (const path of paths) {
    const bytes = await viewBytes(location.viewRoot, path);
    if (bytes === "unsupported")
      skipped.push({ path, contentHash: null, reason: "knowledge_store_view_path_unsupported" });
    else changed.set(path, bytes);
  }
  const ledger = readKnowledgeStore(storage);
  const existing = new Map(
    (await readDocumentProposals(storage, ledger)).map((proposal) => [proposal.itemId, proposal]),
  );
  const checkout = checkoutDigest(location.checkoutRoot);
  const registry = await loadDocumentRegistry(location.checkoutRoot).catch(() => null);
  const ownership = new Map(
    Object.values(registry?.documents ?? {}).map((record) => [record.path, record.ownership.mode]),
  );
  const context = {
    changed,
    // A proposal's base is the checkout's committed bytes the view's base was built on.
    committed: await committedFiles(location.checkoutRoot, `${registration.baseCommit}^`, [
      ...changed.keys(),
    ]),
    ownership,
    aliases: await readKnowledgeAliases(storage),
    existing,
    superseded: (path: string, baseHash: string | null) =>
      [...existing.values()].filter(
        (proposal) =>
          proposal.path === path &&
          proposal.checkoutDigest === checkout &&
          proposal.baseHash !== baseHash,
      ),
    stored: (itemId: string) => ledger.items.has(itemId),
    storage,
    checkout,
  };
  const plans: Planned[] = [];
  for (const group of knowledgeStoreViewGroups(changed)) {
    const planned = await planGroup({ ...context, group });
    if ("plan" in planned) plans.push(planned.plan);
    else
      for (const path of group)
        skipped.push({
          path,
          contentHash: changed.get(path) == null ? null : sha256(changed.get(path)!),
          reason: path === planned.at ? planned.skip : "knowledge_store_view_group_skipped",
        });
  }
  await recordKnowledgeStoreViewSkips(location, skipped, input.now());
  let versions = 0;
  for (const batch of batches(plans)) {
    const decision = await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${sha256(canonicalJson({ view: checkout, changes: batch.changes })).slice(7, 31)}`,
        origin: "lervo",
        baseVersion: readKnowledgeStore(storage).version,
        afterRequestIds: [],
        changes: batch.changes,
      },
      contents: batch.contents,
      writer: "local",
      now: input.now(),
      withVersion: () => batch.events,
    });
    if (decision.outcome === "rejected") {
      if (decision.failureCode === "base_superseded")
        return { status: "held", reason: "base_superseded" };
      throw new Error(`The convergence harvest was refused (${decision.failureCode}).`);
    }
    versions += 1;
  }
  return {
    status: "stored",
    versions,
    items: plans.reduce((sum, plan) => sum + plan.items, 0),
    proposals: plans.reduce((sum, plan) => sum + plan.proposals, 0),
    skipped: skipped.length,
  };
}
