// The one way a document proposal leaves the store without a commit that applied it or a session
// that declined it (ADR-1181): the change that removes the item, and the event that says why.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type { DocumentProposalEndReason } from "@lervo/schemas";
import { sha256 } from "@lervo/repository-knowledge";

import {
  DOCUMENT_PROPOSAL_EVENT,
  documentProposalEventId,
  type StoredDocumentProposal,
} from "./knowledge-store-document-proposal.js";
import type { KnowledgeVersionEvent } from "./knowledge-store-events.js";
import {
  DOCUMENT_PROPOSAL_END_EVENT_SCHEMA_VERSION,
  documentProposalEndWritable,
} from "./knowledge-store-writability.js";

export interface EndedDocumentProposal {
  change: { itemId: string; kind: "document_proposal"; contentHash: null };
  /** Empty below schema 35, whose readers refuse the state; such an end is then unknown. */
  events: KnowledgeVersionEvent[];
}

/** `next` is the proposal item that goes on with what this one held. */
export function endDocumentProposal(
  storage: KnowledgeStoreStorage,
  proposal: StoredDocumentProposal,
  reasonCode: DocumentProposalEndReason,
  next?: string,
): EndedDocumentProposal {
  return {
    change: { itemId: proposal.itemId, kind: "document_proposal", contentHash: null },
    events: documentProposalEndWritable(storage)
      ? [
          {
            type: DOCUMENT_PROPOSAL_EVENT,
            payload: {
              projectId: storage.manifest.projectId,
              proposalId: documentProposalEventId(proposal.itemId),
              documentPathDigest: sha256(proposal.path),
              kind: proposal.kinds.at(-1) ?? "freshness",
              state: "ended",
              reasonCode,
              // The store keeps both, so what an ended proposal said can still be read.
              baseHash: proposal.baseHash,
              contentHash: proposal.contentHash,
              ...(next === undefined ? {} : { nextProposalId: documentProposalEventId(next) }),
            },
            schemaVersion: DOCUMENT_PROPOSAL_END_EVENT_SCHEMA_VERSION,
          },
        ]
      : [],
  };
}
