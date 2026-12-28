// A stored document proposal as harvest writes it, for tests that need one to be there already.
import { sha256 } from "@lervo/repository-knowledge";

import {
  documentProposalEventId,
  documentProposalItemId,
  encodeDocumentProposal,
} from "../src/knowledge-store-document-proposal.js";

/** The store item, the event ID, and the stored bytes of one normalization proposal. */
export function normalizationProposal(
  root: string,
  document: { path: string; baseHash: string | null; proposed: string },
): { itemId: string; eventId: string; bytes: Uint8Array } {
  const itemId = documentProposalItemId(document.path, document.baseHash);
  return {
    itemId,
    eventId: documentProposalEventId(itemId),
    bytes: encodeDocumentProposal({
      schemaVersion: 1,
      path: document.path,
      baseHash: document.baseHash,
      contentHash: sha256(Buffer.from(document.proposed)),
      checkoutDigest: sha256(root),
      kinds: ["normalization"],
    }),
  };
}
