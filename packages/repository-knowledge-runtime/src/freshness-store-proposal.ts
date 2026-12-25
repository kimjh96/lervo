// Freshness as an authority-aware writer (ADR-0687, ADR-0708). Freshness runs in the checkout's
// convergence view, which reads the committed bytes with every pending proposal applied. There the
// edit is applied to the view, and harvest stores it as a document proposal (knowledge-store.md
// "Convergence under store authority"). Harvest is the only proposal writer, so freshness and
// convergence never overwrite each other's change. A candidate verified anywhere else stays
// verified and is never written there.
import type { DocumentFreshnessCandidateV1 } from "@lervo/repository-knowledge";

import type { FreshnessStorage } from "./freshness-document-io.js";
import { knowledgeOwnerWriteRoute, withKnowledgeStoreAt } from "./knowledge-write-route.js";

/**
 * Routes a verified candidate. `null` means the root is a convergence view and the caller applies
 * it; otherwise the candidate waits unchanged.
 */
export async function routeVerifiedFreshness(
  context: { storage: FreshnessStorage; now(): Date },
  candidate: DocumentFreshnessCandidateV1,
): Promise<DocumentFreshnessCandidateV1 | null> {
  const route = await withKnowledgeStoreAt(context.storage.paths.repositoryRoot, async (storage) =>
    knowledgeOwnerWriteRoute(storage),
  );
  return route.route === "view" ? null : candidate;
}
