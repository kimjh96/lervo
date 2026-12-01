import { canonicalJson, sha256 } from "@lervo/repository-knowledge";

/** The settling identity recorded for every rule Lervo applies; no person reviews it (ADR-0561). */
export const LERVO_INSTRUCTION_SETTLER = "lervo";

/**
 * The digest an apply of `candidate` records in `knowledge.materialization.applied`, so a retried
 * apply settles without writing again and a withdrawal can tell the rule was written (#834).
 */
export function instructionCandidateApplyDigest(candidate: {
  candidateId: string;
  candidateHash: string;
}): string {
  return sha256(
    canonicalJson({
      candidateId: candidate.candidateId,
      candidateHash: candidate.candidateHash,
      settledBy: LERVO_INSTRUCTION_SETTLER,
      decision: "apply",
    }),
  );
}
