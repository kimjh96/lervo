// Results freshness applied in the knowledge store view and nobody harvested, when the view's
// files go back to its base (ADR-1146).
import type { DocumentFreshnessCandidateV1 } from "@lervo/repository-knowledge";

import { supersedeFreshnessCandidate } from "./freshness-apply.js";
import type { FreshnessStorage } from "./freshness-document-io.js";
import { listFreshnessCandidates } from "./freshness-state-store.js";

/** The states in which a candidate says that its bytes stand in its document. */
const WRITTEN: ReadonlySet<DocumentFreshnessCandidateV1["state"]> = new Set([
  "applied",
  "partially_applied",
]);

/**
 * Supersedes each candidate that says it changed one of `paths`, whose files are about to lose
 * what was written there. While it says so, freshness takes the change as made and never makes it
 * again. A finding whose change the base already holds does not come back.
 */
export async function releaseFreshnessResults(input: {
  storage: FreshnessStorage;
  paths: readonly string[];
  now: Date;
}): Promise<void> {
  const lost = new Set(input.paths);
  const root = input.storage.paths.repositoryRoot;
  for (const candidate of await listFreshnessCandidates(root, "set_aside"))
    if (WRITTEN.has(candidate.state) && lost.has(candidate.documentPath))
      await supersedeFreshnessCandidate({
        storage: input.storage,
        // Harvest reads these as bytes that stand in the view.
        candidate: { ...candidate, appliedHash: null, commitHash: null },
        now: input.now,
      });
}
