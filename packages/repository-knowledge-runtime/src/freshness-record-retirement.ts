import {
  documentFreshnessPolicy,
  documentFreshnessRecord,
  loadRepositoryKnowledgePolicy,
  type DocumentFreshnessCandidateV1,
} from "@lervo/repository-knowledge";

import type { FreshnessGenerationContext } from "./freshness-generation.js";
import {
  listFreshnessHolds,
  removeFreshnessHold,
  writeFreshnessCandidate,
} from "./freshness-state-store.js";

/** States that already settled the candidate; every other state can still act or hold debt. */
const resolvedStates = new Set<DocumentFreshnessCandidateV1["state"]>([
  "applied",
  "reverted",
  "superseded",
]);

/**
 * ADR-0716 activation: a record is never refreshed for freshness. Every record candidate that is
 * not resolved, a rejected one included, becomes `superseded` with `document_kind_record`, so the
 * debt projection drops its finding (ADR-0561), and record holds are removed. The supersession
 * stays in the private candidate record: `document_kind_record` is not in the published
 * `candidate.rejected` reason enum, which changes only with the next event schema (ADR-0332), so
 * no event is appended for it.
 */
export async function retireRecordFreshnessWork(
  context: FreshnessGenerationContext,
  candidates: readonly DocumentFreshnessCandidateV1[],
): Promise<DocumentFreshnessCandidateV1[]> {
  const root = context.storage.paths.repositoryRoot;
  const { recordRoots } = documentFreshnessPolicy(await loadRepositoryKnowledgePolicy(root));
  const record = (path: string) => documentFreshnessRecord(path, recordRoots);
  const result: DocumentFreshnessCandidateV1[] = [];
  for (const candidate of candidates) {
    if (!record(candidate.documentPath) || resolvedStates.has(candidate.state)) {
      result.push(candidate);
      continue;
    }
    const next: DocumentFreshnessCandidateV1 = {
      ...candidate,
      state: "superseded",
      rejection: {
        reasonCode: "document_kind_record",
        rejectorKind: "deterministic",
        contestedHunkIds: [],
      },
      updatedAt: context.now().toISOString(),
    };
    await writeFreshnessCandidate(root, next);
    result.push(next);
  }
  for (const hold of await listFreshnessHolds(root, "set_aside"))
    if (record(hold.documentPath)) await removeFreshnessHold(root, hold.findingDigest);
  return result;
}
