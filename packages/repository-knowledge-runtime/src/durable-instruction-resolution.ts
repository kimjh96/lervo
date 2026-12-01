// How an applied owner-rule candidate is reported and leaves the queue, wherever its rule went.
import {
  removeDurableInstructionCandidate,
  type DurableInstructionCandidateInspection,
} from "@lervo/repository-knowledge";

import { recordInstructionCandidateResolution } from "./instruction-candidate-exchange-state.js";

export interface AppliedDurableInstruction {
  schemaVersion: 1;
  status: "applied" | "current";
  candidateId: string;
  planId: string;
  ruleId: string;
  targetPath: string;
  replacedPaths: string[];
  /** Rules the candidate listed as replaced without naming them; they stay (issue #830). */
  heldReplacementPaths: string[];
  appliedAt: string;
  /** The rule's commit; null for a rule in the knowledge store or one not committed. */
  commitHash: string | null;
}

function plainCandidate(candidate: DurableInstructionCandidateInspection) {
  const { candidateHash: _hash, artifactPath: _path, ...plain } = candidate;
  return plain;
}

/** Records the candidate as applied for the Hub exchange and removes it from the queue. */
export async function resolveAppliedCandidate(input: {
  repositoryRoot: string;
  candidate: DurableInstructionCandidateInspection;
  now: Date;
}): Promise<void> {
  await recordInstructionCandidateResolution({
    repositoryRoot: input.repositoryRoot,
    candidate: plainCandidate(input.candidate),
    resolution: "applied",
    resolvedAt: input.now,
  });
  await removeDurableInstructionCandidate({
    repositoryRoot: input.repositoryRoot,
    candidateId: input.candidate.candidateId,
    expectedCandidateHash: input.candidate.candidateHash,
  });
}
