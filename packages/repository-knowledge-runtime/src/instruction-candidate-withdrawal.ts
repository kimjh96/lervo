// Issue #834, item 3: withdraws a stored owner-rule candidate before it is applied, or restores
// one, and tells the owner after the fact with the undo (ADR-0561).
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { recordEffectNotice } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import {
  loadDurableInstructionCandidate,
  restoreDurableInstructionCandidate,
  sha256,
  withDurableInstructionCandidateLock,
  withdrawDurableInstructionCandidate,
  type DurableInstructionCandidateInspection,
} from "@lervo/repository-knowledge";

import { instructionCandidateApplyDigest } from "./instruction-candidate-apply-digest.js";

/** A candidate whose rule was already written cannot be withdrawn; the rule is retired instead. */
export class InstructionCandidateAppliedError extends Error {
  readonly code = "instruction_candidate_applied";

  constructor(readonly ruleId: string) {
    super(
      `This owner rule was already written, so withdrawing the candidate would not stop it; retire the rule with lervo knowledge instruction retire ${ruleId}.`,
    );
    this.name = "InstructionCandidateAppliedError";
  }
}

/**
 * Whether an apply already wrote the candidate's rule: its apply was recorded, or its target file
 * holds the text it proposes, as when the rule file is written and its commit is still pending.
 */
async function alreadyApplied(
  repositoryRoot: string,
  candidate: DurableInstructionCandidateInspection,
): Promise<boolean> {
  const written = await readFile(resolve(repositoryRoot, candidate.targetPath)).then(
    (bytes) => sha256(bytes) === candidate.proposedContentHash,
    () => false,
  );
  if (written) return true;
  const storage = await openProjectStorage(repositoryRoot);
  try {
    const digest = instructionCandidateApplyDigest(candidate);
    for (let afterSeq = 0; ;) {
      const page = storage.events.list({
        afterSeq,
        limit: 500,
        types: ["knowledge.materialization.applied"],
      });
      if (page.some((event) => event.payload.approvalDigest === digest)) return true;
      if (page.length < 500) return false;
      afterSeq = page.at(-1)!.seq;
    }
  } finally {
    await storage.close();
  }
}

export async function withdrawInstructionCandidate(input: {
  repositoryRoot: string;
  candidateId: string;
  restore: boolean;
  now: Date;
}): Promise<DurableInstructionCandidateInspection> {
  const { repositoryRoot, candidateId, restore } = input;
  // #834: the same lock the apply holds, so a withdrawal never lands inside an apply.
  const candidate = await withDurableInstructionCandidateLock(
    repositoryRoot,
    candidateId,
    async () => {
      if (restore) return restoreDurableInstructionCandidate({ repositoryRoot, candidateId });
      const stored = await loadDurableInstructionCandidate({ repositoryRoot, candidateId });
      if (await alreadyApplied(repositoryRoot, stored))
        throw new InstructionCandidateAppliedError(stored.ruleId);
      return withdrawDurableInstructionCandidate({ repositoryRoot, candidateId });
    },
  );
  const title = candidate.instruction.title ?? candidate.ruleId;
  // A lost notice loses only the after-the-fact line; the withdrawal itself stands.
  await recordEffectNotice(repositoryRoot, {
    noticeId: `owner_rule_candidate_${restore ? "restore" : "withdrawal"}:${candidateId}:${input.now.toISOString()}`,
    occurredAt: input.now.toISOString(),
    effect: restore ? "owner_rule_candidate_restore" : "owner_rule_candidate_withdrawal",
    targets: [candidateId, candidate.ruleId],
    reason: `"${title}" ${restore ? "is back in the apply queue" : "was withdrawn before it was applied"}`,
    crossCheck: { reviewers: [], verdict: "requested" },
    undo: `lervo knowledge instruction withdraw ${candidateId}${restore ? "" : " --restore"}`,
  }).catch(() => undefined);
  return candidate;
}
