// One harvest group's store changes (knowledge-store.md "Convergence under store authority"):
// a moved file becomes its item and, without an alias, its `knowledge_path` item; a person's
// document becomes the proposal for its committed base, accumulating earlier kinds. Each proposal
// item's hash as the view's base applied it is kept, so the write stores the group only while the
// store still holds it.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256, type KnowledgeItemKind } from "@lervo/repository-knowledge";

import {
  documentProposalDeclined,
  documentProposalEventId,
  documentProposalItemId,
  encodeDocumentProposal,
  type DocumentProposal,
  type DocumentProposalKind,
  type StoredDocumentProposal,
} from "./knowledge-store-document-proposal.js";
import { encodeKnowledgePath, knowledgePathItemId } from "./knowledge-store-item-paths.js";
import type { KnowledgeVersionEvent } from "./knowledge-store.js";
import {
  knowledgeStoreViewDisposition,
  normalizationGroup,
  type KnowledgeStoreViewSkipReason,
} from "./knowledge-store-view-classify.js";

const MAXIMUM_ITEM_BYTES = 64 * 1024;

export interface Planned {
  changes: { itemId: string; kind: KnowledgeItemKind; contentHash: string | null }[];
  contents: Map<string, Uint8Array>;
  events: KnowledgeVersionEvent[];
  /** Each proposal item's content hash as planning read it; a group writes only while still so. */
  expected: Map<string, string | null>;
  items: number;
  proposals: number;
}

export function emptyPlan(): Planned {
  return {
    changes: [],
    contents: new Map(),
    events: [],
    expected: new Map(),
    items: 0,
    proposals: 0,
  };
}

/** One group's item and proposal changes, or the reason it is skipped whole. */
export async function planHarvestGroup(input: {
  group: readonly string[];
  changed: ReadonlyMap<string, Uint8Array | null>;
  committed: ReadonlyMap<string, Uint8Array>;
  ownership: ReadonlyMap<string, string>;
  aliases: ReadonlyMap<string, string>;
  existing: ReadonlyMap<string, StoredDocumentProposal>;
  /** The proposal items the view's base applied, with the content hash it read. */
  baseProposals: ReadonlyMap<string, string>;
  superseded: (path: string, baseHash: string | null) => StoredDocumentProposal[];
  stored: (itemId: string) => boolean;
  /** The bytes freshness applied to each path in the view, by content hash. */
  freshnessApplied: ReadonlyMap<string, string>;
  storage: KnowledgeStoreStorage;
  checkout: string;
}): Promise<{ plan: Planned } | { skip: KnowledgeStoreViewSkipReason; at: string }> {
  const plan = emptyPlan();
  const normalization = normalizationGroup(input.group);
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
    // The store must still hold what the view's base applied; anything else is another writer's.
    plan.expected.set(itemId, input.baseProposals.get(itemId) ?? null);
    for (const stale of input.superseded(path, baseHash)) {
      plan.expected.set(stale.itemId, stale.itemContentHash);
      plan.changes.push({ itemId: stale.itemId, kind: "document_proposal", contentHash: null });
    }
    const kind: DocumentProposalKind = normalization
      ? "normalization"
      : contentHash !== null && input.freshnessApplied.get(path) === contentHash
        ? "freshness"
        : "canonicalization";
    // Convergence returned the document to its committed bytes, or a session declined these
    // bytes for this base: nothing is proposed any more. The view keeps what was declined, so
    // without the second check each harvest stored the proposal again (pli_e5069900).
    if (contentHash === baseHash || documentProposalDeclined(input.storage, itemId, contentHash)) {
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
