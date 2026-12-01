// Stored proposals no one has applied yet (ADR-0687). Under the store's authority, freshness,
// normalization, and canonicalization keep their results as `document_proposal` items, and no
// commit gate offers them yet (plan item for the offer path). While a proposal waits, convergence
// reads its document as settled, so the wait is shown as Lervo debt with its count and oldest age
// instead of hiding behind a current state.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { knowledgeAuthority, type KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";

import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";
import { withKnowledgeStoreAt } from "./knowledge-write-route.js";

export type KnowledgeProposalKind = "freshness" | "normalization" | "canonicalization";

export interface PendingKnowledgeProposals {
  count: number;
  byKind: Record<KnowledgeProposalKind, number>;
  /** When the oldest pending proposal was stored. */
  oldestSince: string;
}

/** The document a proposal changes and the bytes it proposes; `null` for text this cannot read. */
function proposalTarget(
  text: string,
): { kind: KnowledgeProposalKind; documentPath: string; contentHash: string | null } | null {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof value?.documentPath !== "string") return null;
  // A convergence proposal is a manifest; a freshness proposal is its verified candidate.
  if (value.kind === "normalization" || value.kind === "canonicalization")
    return {
      kind: value.kind,
      documentPath: value.documentPath,
      contentHash: typeof value.contentHash === "string" ? value.contentHash : null,
    };
  return {
    kind: "freshness",
    documentPath: value.documentPath,
    contentHash: typeof value.afterHash === "string" ? value.afterHash : null,
  };
}

async function fileHash(repositoryRoot: string, path: string): Promise<string | null> {
  try {
    const bytes = await readFile(resolve(repositoryRoot, path));
    return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  } catch {
    return null;
  }
}

/**
 * Every stored proposal whose document does not yet hold the proposed bytes, or `null` when none
 * waits. A proposal the store cannot read counts as waiting: it was never applied by Lervo either.
 */
export async function readPendingKnowledgeProposals(
  storage: KnowledgeStoreStorage,
  repositoryRoot: string,
): Promise<PendingKnowledgeProposals | null> {
  const ledger = readKnowledgeStore(storage);
  const byKind: Record<KnowledgeProposalKind, number> = {
    freshness: 0,
    normalization: 0,
    canonicalization: 0,
  };
  let oldest: string | null = null;
  for (const item of ledger.items.values()) {
    if (item.kind !== "document_proposal") continue;
    const text = await readKnowledgeContent(storage, item.contentHash)
      .then((bytes) => new TextDecoder().decode(bytes))
      .catch(() => "");
    const target = proposalTarget(text);
    if (
      target !== null &&
      (await fileHash(repositoryRoot, target.documentPath)) === target.contentHash
    )
      continue;
    byKind[target?.kind ?? "freshness"] += 1;
    const version = ledger.history.get(item.itemId)?.at(-1)?.version;
    const since = ledger.versions.find((entry) => entry.version === version)?.publishedAt ?? null;
    if (since !== null && (oldest === null || since < oldest)) oldest = since;
  }
  const count = byKind.freshness + byKind.normalization + byKind.canonicalization;
  return count === 0 ? null : { count, byKind, oldestSince: oldest ?? new Date(0).toISOString() };
}

/**
 * The pending proposals of the repository at `repositoryRoot` once its knowledge is in the store;
 * `null` while the repository holds it, when none waits, or when the store cannot be read, which
 * convergence reports on its own as `knowledge_store_unreadable`.
 */
export function pendingKnowledgeProposalsAt(
  repositoryRoot: string,
): Promise<PendingKnowledgeProposals | null> {
  return withKnowledgeStoreAt(repositoryRoot, async (storage) =>
    knowledgeAuthority(readKnowledgeStore(storage), storage.manifest.projectId) === "store"
      ? readPendingKnowledgeProposals(storage, repositoryRoot)
      : null,
  ).catch(() => null);
}

/** `status` with the pending proposals of the repository at `repositoryRoot`, when any wait. */
export async function withPendingKnowledgeProposals(
  status: KnowledgeConvergenceStatus,
  repositoryRoot: string,
  now: Date = new Date(),
): Promise<KnowledgeConvergenceStatus> {
  const pending = await pendingKnowledgeProposalsAt(repositoryRoot);
  if (pending === null) return status;
  return {
    ...status,
    pendingProposals: {
      count: pending.count,
      byKind: pending.byKind,
      oldestAgeMilliseconds: Math.max(0, now.getTime() - Date.parse(pending.oldestSince)),
    },
  };
}
