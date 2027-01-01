// pli_b0304b57: links in the owner's own documents to files a local store migration moved. Lervo
// never rewrites them (invariant 5): it stores one proposal per document, and the owner's list
// shows those still waiting as one item.
import { inOneOrder } from "@lervo/name-order-contract";
import {
  canonicalJson,
  rewriteKnowledgeLinks,
  sha256,
  type KnowledgeStoreMigrationPlan,
} from "@lervo/repository-knowledge";

import { decode, movedTargets } from "./knowledge-store-migration-cleanup-pull.js";
import {
  KnowledgeStoreMigrationError,
  type KnowledgeStoreMigrationContext,
} from "./knowledge-store-migration-context.js";
import { readBlobs, treeEntries } from "./knowledge-store-migration-git.js";
import { readKnowledgeStoreMigrationPlan } from "./knowledge-store-migration-records.js";
import {
  DOCUMENT_PROPOSAL_EVENT,
  checkoutDigest,
  documentProposalDeclined,
  documentProposalEventId,
  documentProposalItemId,
  encodeDocumentProposal,
  type DocumentProposal,
} from "./knowledge-store-document-proposal.js";
import { readKnowledgeStore, writeKnowledge } from "./knowledge-store.js";

/**
 * One proposal per user-owned document whose links name a moved file, with those links rewritten
 * as `lervo:<kind>/<item-id>`. The owner applies or declines it with `lervo knowledge proposal`;
 * a document already proposed so is left as it is.
 */
export async function proposeLinkRewrites(
  context: KnowledgeStoreMigrationContext,
  plan: KnowledgeStoreMigrationPlan,
): Promise<string[]> {
  const root = context.repositoryRoot;
  const documents = [...new Set(plan.inboundLinks.map((link) => link.document))].sort();
  if (documents.length === 0) return [];
  const entries = await treeEntries(root, "HEAD", documents);
  const blobs = await readBlobs(
    root,
    entries.map((entry) => entry.blob),
  );
  const targets = movedTargets(plan);
  const { storage } = context;
  const stored = readKnowledgeStore(storage);
  const changes: { itemId: string; kind: "document_proposal"; contentHash: string }[] = [];
  const contents = new Map<string, Uint8Array>();
  const events: { type: typeof DOCUMENT_PROPOSAL_EVENT; payload: Record<string, unknown> }[] = [];
  const proposed: string[] = [];
  for (const entry of entries) {
    const before = blobs.get(entry.blob);
    if (before === undefined || targets.has(entry.path)) continue;
    const after = Buffer.from(rewriteKnowledgeLinks(entry.path, decode(before), targets));
    if (after.equals(before)) continue;
    proposed.push(entry.path);
    const baseHash = sha256(before);
    const itemId = documentProposalItemId(entry.path, baseHash);
    const proposal: DocumentProposal = {
      schemaVersion: 1,
      path: entry.path,
      baseHash,
      contentHash: sha256(after),
      checkoutDigest: checkoutDigest(root),
      kinds: ["canonicalization"],
    };
    const encoded = encodeDocumentProposal(proposal);
    if (stored.items.get(itemId)?.contentHash === sha256(encoded)) continue;
    if (documentProposalDeclined(storage, itemId, proposal.contentHash)) continue;
    await storage.artifacts.put(before);
    await storage.artifacts.put(after);
    contents.set(sha256(encoded), encoded);
    changes.push({ itemId, kind: "document_proposal", contentHash: sha256(encoded) });
    events.push({
      type: DOCUMENT_PROPOSAL_EVENT,
      payload: {
        projectId: storage.manifest.projectId,
        proposalId: documentProposalEventId(itemId),
        documentPathDigest: sha256(entry.path),
        kind: "canonicalization",
        state: "stored",
      },
    });
  }
  if (changes.length === 0) return proposed;
  const decision = await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${sha256(canonicalJson({ plan: plan.planId, changes })).slice(7, 31)}`,
      origin: "lervo",
      baseVersion: stored.version,
      afterRequestIds: [],
      changes,
    },
    contents,
    writer: "local",
    now: context.now?.() ?? new Date(),
    withVersion: () => events,
  });
  if (decision.outcome === "rejected")
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_cleanup_held",
      `The proposals for links to moved files were not stored (${decision.failureCode}); run it again.`,
    );
  return proposed;
}

/** The owner's documents whose link proposals from an applied local plan still wait. */
export interface WaitingLinkProposals {
  planId: string;
  documents: string[];
  /** When the oldest of them was stored. */
  since: string;
}

/**
 * Of the proposals `inspectDocumentProposals` read, those the applied local plan stored for links
 * to moved files that are still pending, as one entry for the owner's list; null when none wait.
 */
export async function waitingLinkProposals(
  storage: KnowledgeStoreMigrationContext["storage"],
  proposals: readonly { path: string; pending: boolean; storedAt: string }[],
): Promise<WaitingLinkProposals | null> {
  const ledger = readKnowledgeStore(storage);
  const planId = ledger.appliedPlans.get(storage.manifest.projectId);
  const record = planId === undefined ? undefined : ledger.migrations.get(planId);
  if (record === undefined) return null;
  const plan = await readKnowledgeStoreMigrationPlan(storage, record);
  if (plan.baseSource !== "local") return null;
  const linked = new Set(plan.inboundLinks.map((link) => link.document));
  const waiting = proposals
    .filter((proposal) => proposal.pending && linked.has(proposal.path))
    .sort((left, right) => inOneOrder(left.storedAt, right.storedAt));
  if (waiting.length === 0) return null;
  return {
    planId: plan.planId,
    documents: [...new Set(waiting.map((proposal) => proposal.path))].sort(),
    since: waiting[0]!.storedAt,
  };
}
