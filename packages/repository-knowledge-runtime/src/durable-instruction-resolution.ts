// How an applied owner-rule candidate is reported and leaves the queue, wherever its rule went.
import {
  removeDurableInstructionCandidate,
  type DurableInstructionCandidateInspection,
  type KnowledgeRuleHeldKept,
} from "@lervo/repository-knowledge";

import { forgetRuleSource } from "./instruction-capture-rule-source.js";
import { generatedRuleIdOf } from "./instruction-store-planning.js";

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

/**
 * Settles an applied candidate, wherever its rule went: each rule it replaced is no longer in force,
 * so this Mac forgets who said it and which sections it cited, and a later change to those sections
 * never re-judges or names a retired rule; then the candidate leaves the queue. The sources are
 * forgotten first, so a failure leaves the candidate queued for the next apply.
 */
export async function resolveAppliedCandidate(input: {
  repositoryRoot: string;
  candidate: DurableInstructionCandidateInspection;
  /** The generated rule paths the candidate replaced. */
  replacedPaths: readonly string[];
}): Promise<void> {
  for (const path of input.replacedPaths) {
    const ruleId = generatedRuleIdOf(path);
    if (ruleId !== undefined) await forgetRuleSource(input.repositoryRoot, ruleId);
  }
  await removeDurableInstructionCandidate({
    repositoryRoot: input.repositoryRoot,
    candidateId: input.candidate.candidateId,
    expectedCandidateHash: input.candidate.candidateHash,
  });
}
