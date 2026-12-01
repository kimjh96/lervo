// Issue #834, item 3: withdraws a stored owner-rule candidate before it is applied, or restores
// one, and tells the owner after the fact with the undo (ADR-0561).
import { recordEffectNotice } from "@lervo/project";
import {
  restoreDurableInstructionCandidate,
  withdrawDurableInstructionCandidate,
  type DurableInstructionCandidateInspection,
} from "@lervo/repository-knowledge";

export async function withdrawInstructionCandidate(input: {
  repositoryRoot: string;
  candidateId: string;
  restore: boolean;
  now: Date;
}): Promise<DurableInstructionCandidateInspection> {
  const { repositoryRoot, candidateId, restore } = input;
  const candidate = restore
    ? await restoreDurableInstructionCandidate({ repositoryRoot, candidateId })
    : await withdrawDurableInstructionCandidate({ repositoryRoot, candidateId });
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
