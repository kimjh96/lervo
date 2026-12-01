// Freshness as an authority-aware writer (ADR-0687, rollout step 4). While the repository holds its
// knowledge, Lervo applies a verified freshness edit itself. Once the store holds it, Lervo never
// writes repository bytes on its own: the verified change is stored as a document proposal, which
// the next pull request that touches the document applies. A checkout whose event writer cannot
// write the store leaves the candidate verified, and a later cycle stores it after the upgrade.
import {
  canonicalJson,
  knowledgeProposalItemId,
  sha256,
  type DocumentFreshnessCandidateV1,
} from "@lervo/repository-knowledge";

import type { FreshnessStorage } from "./freshness-document-io.js";
import { writeFreshnessCandidate } from "./freshness-state-store.js";
import { readKnowledgeStore, writeKnowledge } from "./knowledge-store.js";
import { knowledgeOwnerWriteRoute, withKnowledgeStoreAt } from "./knowledge-write-route.js";

/**
 * Routes a verified candidate. `null` means the repository holds the knowledge and the caller
 * applies it as before; otherwise the candidate as it is after routing.
 */
export async function routeVerifiedFreshness(
  context: { storage: FreshnessStorage; now(): Date },
  candidate: DocumentFreshnessCandidateV1,
): Promise<DocumentFreshnessCandidateV1 | null> {
  const root = context.storage.paths.repositoryRoot;
  const routed = await withKnowledgeStoreAt(root, async (storage) => {
    const route = knowledgeOwnerWriteRoute(storage);
    if (route.route !== "store") return route.route;
    const bytes = new TextEncoder().encode(`${canonicalJson(candidate)}\n`);
    const contentHash = sha256(bytes);
    const proposalId = `kpr_${sha256(candidate.candidateId).slice(7, 31)}`;
    const decision = await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${sha256(canonicalJson({ freshness: candidate.candidateId, contentHash })).slice(7, 31)}`,
        origin: "lervo",
        baseVersion: readKnowledgeStore(storage).version,
        afterRequestIds: [],
        changes: [
          {
            itemId: knowledgeProposalItemId(candidate.candidateId),
            kind: "document_proposal",
            contentHash,
          },
        ],
      },
      contents: new Map([[contentHash, bytes]]),
      writer: "local",
      now: context.now(),
      withVersion: () => [
        {
          type: "knowledge.proposal.recorded",
          payload: {
            projectId: storage.manifest.projectId,
            proposalId,
            documentPathDigest: sha256(candidate.documentPath),
            kind: "freshness",
            state: "stored",
          },
        },
      ],
    });
    return decision.outcome === "rejected" ? "held" : "stored";
  });
  if (routed === "repository") return null;
  // Held: the candidate stays verified and is routed again next cycle.
  if (routed === "held") return candidate;
  const suggested: DocumentFreshnessCandidateV1 = {
    ...candidate,
    state: "suggested",
    updatedAt: context.now().toISOString(),
  };
  await writeFreshnessCandidate(root, suggested);
  return suggested;
}
