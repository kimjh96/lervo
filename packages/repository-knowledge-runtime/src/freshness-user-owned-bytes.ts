import type { DocumentFreshnessCandidateV1 } from "@lervo/repository-knowledge";

import { knowledgeStoreViewOf } from "./knowledge-store-view-location.js";

/**
 * Where a candidate made at this root sends user-owned bytes (ADR-0687). In a convergence view an
 * apply only becomes a document proposal, so they are proposed; in a checkout they stay a
 * suggestion (AGENTS.md invariant 5).
 */
export async function freshnessUserOwnedBytes(
  root: string,
): Promise<Pick<DocumentFreshnessCandidateV1, "userOwnedBytes">> {
  return (await knowledgeStoreViewOf(root)) === null ? {} : { userOwnedBytes: "proposed" };
}
