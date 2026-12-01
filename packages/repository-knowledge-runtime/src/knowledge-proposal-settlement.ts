// What the convergence checkout's commits settle about stored proposals (delivery.md "Proposals
// for repository documents"), once per worker turn under store authority:
// - applied: a commit made the document's bytes the proposal's content, or the bytes `apply`
//   merged with that session's change, by hand or not. The version that removes the proposal
//   records `applied` with that commit.
// - aged: a proposal still pending seven days after its current lifetime began records `aged`
//   once per lifetime.
// - pruned: proposals for other bases are capped per document, oldest lifetime first, so they
//   cannot grow without bound. A proposal pending in this checkout is never pruned.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { knowledgeAuthority, sha256 } from "@lervo/repository-knowledge";

import { KNOWLEDGE_PROPOSAL_AGED_MS } from "./knowledge-proposal-debt.js";
import { lastCommitOf } from "./knowledge-proposal-git.js";
import { readKnowledgeProposalOffers } from "./knowledge-proposal-offer-state.js";
import {
  knowledgeProposalOutcomeEvent,
  removeDocumentProposals,
} from "./knowledge-proposal-outcome.js";
import {
  documentProposalLifetime,
  readDocumentProposals,
  type StoredDocumentProposal,
} from "./knowledge-store-document-proposal.js";
import {
  knowledgeStoreWritable,
  readKnowledgeStore,
  recordKnowledgeStoreEvent,
  type KnowledgeVersionEvent,
} from "./knowledge-store.js";
import { committedFiles } from "./knowledge-store-view-git.js";

/** At most this many proposals per document, across every base. */
export const MAXIMUM_PROPOSALS_PER_DOCUMENT = 4;

export interface KnowledgeProposalSettlement {
  applied: number;
  /** Pending proposals waiting at least seven days; each records `aged` once per lifetime. */
  aged: number;
  pruned: number;
}

const NONE: KnowledgeProposalSettlement = { applied: 0, aged: 0, pruned: 0 };

/** Proposals past the per-document cap, oldest lifetime first, never one pending here. */
function overCap(
  proposals: readonly StoredDocumentProposal[],
  pendingHere: ReadonlySet<string>,
  lifetimeOf: (itemId: string) => number,
): StoredDocumentProposal[] {
  const byPath = new Map<string, StoredDocumentProposal[]>();
  for (const proposal of proposals)
    byPath.set(proposal.path, [...(byPath.get(proposal.path) ?? []), proposal]);
  return [...byPath.values()].flatMap((group) =>
    group
      .filter((proposal) => !pendingHere.has(proposal.itemId))
      .sort((left, right) => lifetimeOf(left.itemId) - lifetimeOf(right.itemId))
      .slice(0, Math.max(0, group.length - MAXIMUM_PROPOSALS_PER_DOCUMENT)),
  );
}

/** Settles the store's proposals against the checkout at `root`'s HEAD. */
export async function settleKnowledgeProposals(input: {
  storage: KnowledgeStoreStorage;
  root: string;
  now: Date;
}): Promise<KnowledgeProposalSettlement> {
  const { storage, root, now } = input;
  if (!knowledgeStoreWritable(storage)) return NONE;
  const ledger = readKnowledgeStore(storage);
  if (knowledgeAuthority(ledger, storage.manifest.projectId) !== "store") return NONE;
  const proposals = await readDocumentProposals(storage, ledger);
  if (proposals.length === 0) return NONE;
  const committed = await committedFiles(root, "HEAD", [
    ...new Set(proposals.map((proposal) => proposal.path)),
  ]);
  const offers = await readKnowledgeProposalOffers(root);
  const applied: StoredDocumentProposal[] = [];
  const events: KnowledgeVersionEvent[] = [];
  const pendingHere = new Set<string>();
  let aged = 0;
  for (const proposal of proposals) {
    const bytes = committed.get(proposal.path);
    const head = bytes === undefined ? null : sha256(bytes);
    const offer = offers[proposal.itemId];
    if (head === proposal.baseHash) {
      pendingHere.add(proposal.itemId);
      const lifetime = documentProposalLifetime(ledger, proposal.itemId);
      if (
        lifetime === null ||
        now.getTime() - Date.parse(lifetime.since) < KNOWLEDGE_PROPOSAL_AGED_MS
      )
        continue;
      aged += 1;
      const event = knowledgeProposalOutcomeEvent(storage, proposal, { state: "aged" });
      recordKnowledgeStoreEvent(
        storage,
        "knowledge.proposal.recorded",
        { ...event.payload, occurredAt: now.toISOString() },
        { ...event.payload, lifetimeVersion: lifetime.version },
      );
      continue;
    }
    if (head !== proposal.contentHash && (head === null || head !== offer?.appliedHash)) continue;
    const commitSha = await lastCommitOf(root, proposal.path);
    if (commitSha === null) continue;
    applied.push(proposal);
    events.push(
      knowledgeProposalOutcomeEvent(storage, proposal, {
        state: "applied",
        commitSha,
        sessionDigest: offer?.sessionDigest ?? null,
      }),
    );
  }
  const appliedIds = new Set(applied.map((proposal) => proposal.itemId));
  const pruned = overCap(
    proposals.filter((proposal) => !appliedIds.has(proposal.itemId)),
    pendingHere,
    (itemId) => documentProposalLifetime(ledger, itemId)?.version ?? 0,
  );
  const removed = await removeDocumentProposals(storage, [...applied, ...pruned], events, now);
  return removed ? { applied: applied.length, aged, pruned: pruned.length } : { ...NONE, aged };
}
