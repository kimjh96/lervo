// Resolving an offered document proposal (delivery.md "Proposals for repository documents"): the
// agent applies it into the checkout's working tree, merged with its own change, and commits it as
// its own commit; or declines it with a reason code. `apply` writes only that document and its
// frozen-list line. `applied` itself is recorded once a commit holds the bytes (settlement).
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256, withKnowledgeFrozenList } from "@lervo/repository-knowledge";

import { readDocumentProposalContent } from "./knowledge-store-document-proposal.js";
import { mergeThreeWay, workingFiles, writeWorkingFile } from "./knowledge-proposal-git.js";
import { frozenListNow, pendingAt, PRETTIER_IGNORE } from "./knowledge-proposal-offer.js";
import {
  readKnowledgeProposalOffers,
  writeKnowledgeProposalOffers,
  type KnowledgeProposalOffers,
} from "./knowledge-proposal-offer-state.js";
import {
  findDocumentProposal,
  knowledgeProposalOutcomeEvent,
  KnowledgeProposalError,
  removeDocumentProposals,
} from "./knowledge-proposal-outcome.js";
import {
  knowledgeStoreWritable,
  readKnowledgeStore,
  recordKnowledgeStoreEvent,
} from "./knowledge-store.js";

export type KnowledgeProposalApplication =
  | { status: "applied"; path: string; frozenListRemovals: string[] }
  | { status: "conflict" | "not_pending"; path: string };

/**
 * Writes a pending proposal, merged with the checkout's bytes, into its working tree, and deletes
 * its frozen-list line if the list still names it. Nothing is staged or committed: the agent
 * commits it. A conflict writes nothing. `applied` is recorded once a commit holds the bytes.
 */
export async function applyKnowledgeProposal(input: {
  storage: KnowledgeStoreStorage;
  root: string;
  proposalId: string;
  sessionDigest: string | null;
  now: Date;
}): Promise<KnowledgeProposalApplication> {
  const { storage, root } = input;
  const ledger = readKnowledgeStore(storage);
  const proposal = await findDocumentProposal(storage, ledger, input.proposalId);
  const pending = (await pendingAt(storage, ledger, root, new Set([proposal.path]))).find(
    (entry) => entry.proposal.itemId === proposal.itemId,
  );
  if (pending === undefined) return { status: "not_pending", path: proposal.path };
  const ours = (await workingFiles(root, [proposal.path])).get(proposal.path) ?? null;
  const theirs = await readDocumentProposalContent(storage, proposal);
  const merge = await mergeThreeWay(root, { base: pending.base, ours, theirs });
  if (merge.status === "conflict") return { status: "conflict", path: proposal.path };
  await writeWorkingFile(root, proposal.path, merge.bytes);
  const frozen = await frozenListNow(root);
  const removals = frozen.paths.has(proposal.path) ? [proposal.path] : [];
  if (frozen.text !== null && removals.length > 0)
    await writeWorkingFile(
      root,
      PRETTIER_IGNORE,
      new TextEncoder().encode(
        withKnowledgeFrozenList(
          frozen.text,
          [...frozen.paths].filter((path) => path !== proposal.path),
        ),
      ),
    );
  const offers: KnowledgeProposalOffers = await readKnowledgeProposalOffers(root);
  const prior = offers[proposal.itemId];
  offers[proposal.itemId] = {
    itemContentHash: proposal.itemContentHash,
    sessionDigest: input.sessionDigest ?? prior?.sessionDigest ?? null,
    offeredAt: prior?.offeredAt ?? input.now.toISOString(),
    appliedHash: merge.bytes === null ? null : sha256(merge.bytes),
  };
  await writeKnowledgeProposalOffers(root, offers, new Set(ledger.items.keys()));
  return { status: "applied", path: proposal.path, frozenListRemovals: removals };
}

/**
 * Records that the agent declined a proposal. `out_of_scope` keeps it for the next pull request
 * that touches the document; `incorrect` and `superseded` remove it in the version that records
 * the decline, and convergence may derive a new one.
 */
export async function declineKnowledgeProposal(input: {
  storage: KnowledgeStoreStorage;
  root: string;
  proposalId: string;
  reasonCode: "out_of_scope" | "incorrect" | "superseded";
  sessionDigest: string | null;
  now: Date;
}): Promise<{ path: string; removed: boolean }> {
  const { storage, root } = input;
  if (!knowledgeStoreWritable(storage))
    throw new KnowledgeProposalError(
      "knowledge_store_inactive",
      "This checkout's event writer does not record knowledge store events yet; run `lervo upgrade --apply`.",
    );
  const ledger = readKnowledgeStore(storage);
  const proposal = await findDocumentProposal(storage, ledger, input.proposalId);
  const offers = await readKnowledgeProposalOffers(root);
  const sessionDigest = input.sessionDigest ?? offers[proposal.itemId]?.sessionDigest ?? null;
  if (sessionDigest === null)
    throw new KnowledgeProposalError(
      "knowledge_proposal_session_unknown",
      "No session was offered this proposal and this provider does not name its session; pass --session with the provider session id.",
    );
  const event = knowledgeProposalOutcomeEvent(storage, proposal, {
    state: "declined",
    reasonCode: input.reasonCode,
    sessionDigest,
  });
  if (input.reasonCode !== "out_of_scope") {
    const removed = await removeDocumentProposals(storage, [proposal], [event], input.now);
    return { path: proposal.path, removed };
  }
  recordKnowledgeStoreEvent(
    storage,
    "knowledge.proposal.recorded",
    { ...event.payload, occurredAt: input.now.toISOString() },
    { ...event.payload, itemContentHash: proposal.itemContentHash },
  );
  offers[proposal.itemId] = {
    itemContentHash: proposal.itemContentHash,
    sessionDigest,
    offeredAt: offers[proposal.itemId]?.offeredAt ?? input.now.toISOString(),
    appliedHash: null,
  };
  await writeKnowledgeProposalOffers(root, offers, new Set(ledger.items.keys()));
  return { path: proposal.path, removed: false };
}
