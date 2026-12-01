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
import { frozenListPathsAmong } from "./frozen-list-drops.js";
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
    // The verified candidate, with the frozen-list line applying it deletes (frozen-list-drops.ts).
    const frozenListRemovals = await frozenListPathsAmong(root, [candidate.documentPath]);
    const bytes = new TextEncoder().encode(
      `${canonicalJson({ ...candidate, frozenListRemovals })}\n`,
    );
    const contentHash = sha256(bytes);
    const itemId = knowledgeProposalItemId(candidate.candidateId);
    // The event names the proposal by the same digest as its store item.
    const proposalId = `kpr_${itemId.slice("proposal_".length)}`;
    const decision = await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${sha256(canonicalJson({ freshness: candidate.candidateId, contentHash })).slice(7, 31)}`,
        origin: "lervo",
        baseVersion: readKnowledgeStore(storage).version,
        afterRequestIds: [],
        changes: [{ itemId, kind: "document_proposal", contentHash }],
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
    if (decision.outcome !== "rejected") return "stored";
    // Only a write that lost a race is tried again; any other refusal is a failure to report.
    if (decision.failureCode === "base_superseded") return "held";
    throw new Error(`The freshness proposal was refused (${decision.failureCode}).`);
  });
  if (routed === "repository") return null;
  // Held, or raced: the candidate stays verified and is routed again next cycle.
  if (routed === "held") return candidate;
  const suggested: DocumentFreshnessCandidateV1 = {
    ...candidate,
    state: "suggested",
    updatedAt: context.now().toISOString(),
  };
  await writeFreshnessCandidate(root, suggested);
  return suggested;
}
