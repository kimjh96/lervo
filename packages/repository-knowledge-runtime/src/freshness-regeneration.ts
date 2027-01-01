import { inOneOrder } from "@lervo/name-order-contract";
import type { DocumentFreshnessCandidateV1 } from "@lervo/repository-knowledge";

import type { FreshnessRegenerationEvidence } from "./freshness-evidence-bundle.js";

/**
 * ADR-0561: the failure of the finding's latest candidate, as evidence for its regeneration. A
 * cross-check disagreement passes each contested replacement with the reviewer's reason, or for a
 * no-change answer the reason alone (ADR-1119); an answer that could not determine the value passes
 * its explanation.
 */
export function freshnessRegenerationEvidence(
  candidates: readonly DocumentFreshnessCandidateV1[],
  findingDigest: string,
): FreshnessRegenerationEvidence | undefined {
  const latest = candidates
    .filter((candidate) => candidate.findingDigest === findingDigest)
    .sort((left, right) => inOneOrder(right.createdAt, left.createdAt))[0];
  if (latest?.state !== "rejected") return undefined;
  if (latest.rejection?.reasonCode === "cross_check_disagreement") {
    const replacements = new Map(latest.hunks.map((hunk) => [hunk.hunkId, hunk.replacement]));
    return {
      predecessorCandidateId: latest.candidateId,
      failure: "cross_check_disagreement",
      items: [
        ...(latest.reviewDisagreement === undefined
          ? []
          : [{ before: null, after: null, reason: latest.reviewDisagreement }]),
        ...(latest.crossCheckReview?.verdicts ?? [])
          .filter((verdict) => verdict.verdict === "disagree")
          .map((verdict) => ({
            before: null,
            after: replacements.get(verdict.hunkId) ?? null,
            reason: verdict.reason,
          })),
      ],
    };
  }
  if (
    latest.operation === "needs_owner_input" &&
    latest.rejection?.reasonCode === "candidate_invalid"
  )
    return {
      predecessorCandidateId: latest.candidateId,
      failure: "evidence_undetermined",
      items: [{ before: null, after: null, reason: latest.explanation ?? "No explanation." }],
    };
  return undefined;
}
