// What happens to a stored document proposal after harvest stored it (delivery.md "Proposals for
// repository documents"): its `knowledge.proposal.recorded` outcomes, and the one store write
// besides harvest that touches proposals, a removal. Harvest stays the only writer of proposal
// content; a removal only takes out a proposal a commit applied, an agent declined as wrong or
// superseded, or the per-document cap pruned.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { canonicalJson, sha256, type KnowledgeStoreLedger } from "@lervo/repository-knowledge";

import {
  documentProposalEventId,
  readDocumentProposals,
  type StoredDocumentProposal,
} from "./knowledge-store-document-proposal.js";
import {
  readKnowledgeStore,
  writeKnowledge,
  type KnowledgeVersionEvent,
} from "./knowledge-store.js";

export type KnowledgeProposalOutcome =
  | { state: "offered"; sessionDigest: string }
  | { state: "applied"; commitSha: string; sessionDigest: string | null }
  | {
      state: "declined";
      reasonCode: "out_of_scope" | "incorrect" | "superseded";
      sessionDigest: string;
    }
  | { state: "aged" };

/** The `knowledge.proposal.recorded` event of one outcome: IDs, digests, and codes only. */
export function knowledgeProposalOutcomeEvent(
  storage: Pick<KnowledgeStoreStorage, "manifest">,
  proposal: Pick<StoredDocumentProposal, "itemId" | "path" | "kinds">,
  outcome: KnowledgeProposalOutcome,
): KnowledgeVersionEvent {
  const { sessionDigest, ...rest } = { sessionDigest: null, ...outcome };
  return {
    type: "knowledge.proposal.recorded",
    payload: {
      projectId: storage.manifest.projectId,
      proposalId: documentProposalEventId(proposal.itemId),
      documentPathDigest: sha256(proposal.path),
      kind: proposal.kinds.at(-1) ?? "canonicalization",
      ...rest,
      ...(sessionDigest === null ? {} : { sessionDigest }),
    },
  };
}

export class KnowledgeProposalError extends Error {
  constructor(
    readonly code:
      | "knowledge_proposal_missing"
      | "knowledge_proposal_session_unknown"
      | "knowledge_store_inactive",
    message: string,
  ) {
    super(message);
    this.name = "KnowledgeProposalError";
  }
}

/** The proposal a `kpr_…` proposal ID or a `proposal_…` item ID names. */
export async function findDocumentProposal(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  proposalId: string,
): Promise<StoredDocumentProposal> {
  const found = (await readDocumentProposals(storage, ledger)).find(
    (proposal) =>
      proposal.itemId === proposalId || documentProposalEventId(proposal.itemId) === proposalId,
  );
  if (found === undefined)
    throw new KnowledgeProposalError(
      "knowledge_proposal_missing",
      `The store holds no document proposal ${proposalId}; list them with \`lervo knowledge proposals\`.`,
    );
  return found;
}

/**
 * Removes proposals in one version that carries `events`. The request names each item's content
 * and the version read, so a proposal stored again later and removed again is a new request.
 * `false` when another write changed one of them first; the caller decides again next time.
 */
export async function removeDocumentProposals(
  storage: KnowledgeStoreStorage,
  proposals: readonly Pick<StoredDocumentProposal, "itemId" | "itemContentHash">[],
  events: readonly KnowledgeVersionEvent[],
  now: Date,
): Promise<boolean> {
  if (proposals.length === 0) return true;
  const ledger = readKnowledgeStore(storage);
  if (
    proposals.some(
      (proposal) => ledger.items.get(proposal.itemId)?.contentHash !== proposal.itemContentHash,
    )
  )
    return false;
  const removed = proposals.map((proposal) => [proposal.itemId, proposal.itemContentHash]);
  const decision = await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${sha256(canonicalJson({ removed, version: ledger.version })).slice(7, 31)}`,
      origin: "lervo",
      baseVersion: ledger.version,
      afterRequestIds: [],
      changes: proposals.map((proposal) => ({
        itemId: proposal.itemId,
        kind: "document_proposal" as const,
        contentHash: null,
      })),
    },
    contents: new Map(),
    writer: "local",
    now,
    withVersion: () => events,
  });
  return decision.outcome === "publish" || decision.outcome === "already_applied";
}
