// How an applied owner-rule candidate is reported and leaves the queue, wherever its rule went.
import {
  removeDurableInstructionCandidate,
  type DurableInstructionCandidateInspection,
  type KnowledgeRuleHeldKept,
  type KnowledgeRuleReturnedPart,
} from "@lervo/repository-knowledge";

import { forgetRuleSource } from "./instruction-capture-rule-source.js";
import type { NamedLaterRule } from "./instruction-capture-later-rule.js";
import { generatedRuleIdOf } from "./instruction-store-planning.js";

export interface AppliedDurableInstruction {
  schemaVersion: 1;
  /**
   * `not_applied`: the candidate left the queue without a rule, because the words it rests on may no
   * longer bring one in force (ADR-0938); `reasonId` says why.
   */
  status: "applied" | "current" | "not_applied";
  /** Set for `not_applied` only. */
  reasonId?: string;
  /** ADR-1084: the owner's later rules that stopped it; absent when none did. */
  laterRules?: NamedLaterRule[];
  candidateId: string;
  planId: string;
  ruleId: string;
  targetPath: string;
  replacedPaths: string[];
  /** Rules that stay in force with some sentences replaced; absent on the repository route. */
  partlyReplacedPaths?: string[];
  /** Sentences of older rules that hold again (ADR-1063); absent on the repository route. */
  returnedParts?: KnowledgeRuleReturnedPart[];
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
  /** Whether that scope was left out because it was taken back while it was derived. */
  scopeTakenBack?: boolean;
  /** Whether the store version carried the enforcement profile intake derived for the text. */
  enforcementPlaced?: boolean;
  /** Why the outcome of the rule's placement mark could not be kept; absent when it was. */
  placementMarkUnkept?: string;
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
  await leaveQueue(input);
}

/**
 * Settles a candidate whose rule does not come in force (ADR-0938): this Mac forgets who said that
 * rule, unless its source still serves another candidate or a rule that can come back.
 */
export async function resolveUnappliedCandidate(input: {
  repositoryRoot: string;
  candidate: DurableInstructionCandidateInspection;
  keepSource: boolean;
}): Promise<void> {
  if (!input.keepSource) await forgetRuleSource(input.repositoryRoot, input.candidate.ruleId);
  await leaveQueue(input);
}

async function leaveQueue(input: {
  repositoryRoot: string;
  candidate: DurableInstructionCandidateInspection;
}): Promise<void> {
  await removeDurableInstructionCandidate({
    repositoryRoot: input.repositoryRoot,
    candidateId: input.candidate.candidateId,
    expectedCandidateHash: input.candidate.candidateHash,
  });
}
