// How an applied owner-rule candidate is reported and leaves the queue, wherever its rule went.
import {
  removeDurableInstructionCandidate,
  type DurableInstructionCandidateInspection,
  type KnowledgeRuleHeldKept,
} from "@lervo/repository-knowledge";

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
  /**
   * Each held rule with why it stays, as the store recorded it (ADR-0782); absent on the
   * repository route, which runs no conflict check.
   */
  heldReplacementKept?: KnowledgeRuleHeldKept[];
  appliedAt: string;
  /** The rule's commit; null for a rule in the knowledge store or one not committed. */
  commitHash: string | null;
  /** Whether the store version carried the scope intake derived for the rule's text. */
  scopePlaced?: boolean;
  /** Whether the store version carried the enforcement profile intake derived for the text. */
  enforcementPlaced?: boolean;
}

/** Removes an applied candidate from the queue; `now` is kept for callers that record the time. */
export async function resolveAppliedCandidate(input: {
  repositoryRoot: string;
  candidate: DurableInstructionCandidateInspection;
  now: Date;
}): Promise<void> {
  await removeDurableInstructionCandidate({
    repositoryRoot: input.repositoryRoot,
    candidateId: input.candidate.candidateId,
    expectedCandidateHash: input.candidate.candidateHash,
  });
}
