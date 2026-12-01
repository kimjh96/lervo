// Stored proposals no one has applied yet (ADR-0687, knowledge-store.md "Convergence under store
// authority"). Under the store's authority, harvest keeps freshness, normalization, and
// canonicalization results as document proposals, which the commit gate and Stop offer when a
// change touches their documents. While a proposal waits, its document reads as settled in the
// convergence view, so the wait is shown as Lervo debt with its count, oldest age, and the count
// waiting seven days, instead of hiding behind a current state.
import { realpath } from "node:fs/promises";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeAuthority,
  sha256,
  type KnowledgeConvergenceStatus,
} from "@lervo/repository-knowledge";

import {
  documentProposalLifetime,
  documentProposalPending,
  readDocumentProposals,
  type DocumentProposalKind,
} from "./knowledge-store-document-proposal.js";
import { readKnowledgeStore } from "./knowledge-store.js";
import { committedFiles } from "./knowledge-store-view-git.js";
import { withKnowledgeStoreAt } from "./knowledge-write-route.js";

export interface PendingKnowledgeProposals {
  count: number;
  /** Proposals by the writer that last contributed to each. */
  byKind: Record<DocumentProposalKind, number>;
  /** Pending proposals waiting at least seven days, which raise `knowledge_proposal_aged`. */
  aged: number;
  /** When the oldest pending proposal's current lifetime began. */
  oldestSince: string;
}

/** A proposal pending this long is `aged` (delivery.md "Proposals for repository documents"). */
export const KNOWLEDGE_PROPOSAL_AGED_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Every stored proposal still pending in the checkout at `repositoryRoot`, whose committed bytes
 * are still the proposal's base, or `null` when none waits. A proposal for another base, such as
 * another branch's, is not this checkout's to apply.
 */
export async function readPendingKnowledgeProposals(
  storage: KnowledgeStoreStorage,
  repositoryRoot: string,
  now: Date = new Date(),
): Promise<PendingKnowledgeProposals | null> {
  const ledger = readKnowledgeStore(storage);
  const proposals = await readDocumentProposals(storage, ledger);
  if (proposals.length === 0) return null;
  const committed = await committedFiles(repositoryRoot, "HEAD", [
    ...new Set(proposals.map((proposal) => proposal.path)),
  ]);
  const byKind: Record<DocumentProposalKind, number> = {
    freshness: 0,
    normalization: 0,
    canonicalization: 0,
  };
  let oldest: string | null = null;
  let aged = 0;
  for (const proposal of proposals) {
    const bytes = committed.get(proposal.path);
    if (!documentProposalPending(proposal, bytes === undefined ? null : sha256(bytes))) continue;
    byKind[proposal.kinds.at(-1) ?? "canonicalization"] += 1;
    const since = documentProposalLifetime(ledger, proposal.itemId)?.since ?? null;
    if (since !== null && now.getTime() - Date.parse(since) >= KNOWLEDGE_PROPOSAL_AGED_MS)
      aged += 1;
    if (since !== null && (oldest === null || since < oldest)) oldest = since;
  }
  const count = byKind.freshness + byKind.normalization + byKind.canonicalization;
  return count === 0
    ? null
    : { count, byKind, aged, oldestSince: oldest ?? new Date(0).toISOString() };
}

/**
 * The pending proposals of the checkout at `repositoryRoot` once its knowledge is in the store;
 * `null` while the repository holds it, when none waits, or when the store cannot be read, which
 * convergence reports on its own as `knowledge_store_unreadable`.
 */
export async function pendingKnowledgeProposalsAt(
  repositoryRoot: string,
  now: Date = new Date(),
): Promise<PendingKnowledgeProposals | null> {
  const root = await realpath(repositoryRoot).catch(() => repositoryRoot);
  return withKnowledgeStoreAt(root, async (storage) =>
    knowledgeAuthority(readKnowledgeStore(storage), storage.manifest.projectId) === "store"
      ? readPendingKnowledgeProposals(storage, root, now)
      : null,
  ).catch(() => null);
}

/** `status` with the pending proposals of the checkout at `repositoryRoot`, when any wait. */
export async function withPendingKnowledgeProposals(
  status: KnowledgeConvergenceStatus,
  repositoryRoot: string,
  now: Date = new Date(),
): Promise<KnowledgeConvergenceStatus> {
  const pending = await pendingKnowledgeProposalsAt(repositoryRoot, now);
  if (pending === null) return status;
  return {
    ...status,
    pendingProposals: {
      count: pending.count,
      byKind: pending.byKind,
      aged: pending.aged,
      oldestAgeMilliseconds: Math.max(0, now.getTime() - Date.parse(pending.oldestSince)),
    },
  };
}
