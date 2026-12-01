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
import { instructionCandidateApplyAuthority } from "./instruction-candidate-apply-authority.js";

/** Why a withdrawal or restore changed nothing; each message says what to do instead. */
export class InstructionWithdrawalRefusedError extends Error {
  readonly code = "instruction_withdrawal_refused";

  constructor(
    readonly reason: "hub_coordinated" | "already_applied" | "already_in_force",
    message: string,
  ) {
    super(message);
    this.name = "InstructionWithdrawalRefusedError";
  }
}

/** Whether an apply of this candidate was recorded, which happens before its commit settles. */
async function applyRecorded(
  repositoryRoot: string,
  candidate: DurableInstructionCandidateInspection,
): Promise<boolean> {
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

/**
 * Refuses a withdrawal that would not stop the rule. On a Hub-coordinated project every host keeps
 * its own copy of a candidate until the exchange resolves it, so withdrawing here would not reach
 * the host that applies it (cross-host withdrawal: `pli_5aa35704a6ccf2d8e30fa359`).
 */
async function refuseUnlessWithdrawable(
  repositoryRoot: string,
  candidate: DurableInstructionCandidateInspection | null,
): Promise<void> {
  const authority = await instructionCandidateApplyAuthority(repositoryRoot);
  if (authority.status !== "single_host")
    throw new InstructionWithdrawalRefusedError(
      "hub_coordinated",
      `This project applies owner rules through the Hub exchange${authority.status === "owner_elsewhere" && authority.holderLabel !== null ? ` on ${authority.holderLabel}` : ""}, and every host keeps its own copy of a candidate, so a withdrawal here would not reach the others. Nothing was changed. Withdrawal works on single-host projects for now.`,
    );
  if (candidate === null) return;
  if (await applyRecorded(repositoryRoot, candidate))
    throw new InstructionWithdrawalRefusedError(
      "already_applied",
      `This owner rule was already written, so withdrawing the candidate would not stop it; retire the rule with lervo knowledge instruction retire ${candidate.ruleId}.`,
    );
  // The same text already in its file without this candidate's apply: an earlier rule says it.
  const inForce = await readFile(resolve(repositoryRoot, candidate.targetPath)).then(
    (bytes) => sha256(bytes) === candidate.proposedContentHash,
    () => false,
  );
  if (inForce)
    throw new InstructionWithdrawalRefusedError(
      "already_in_force",
      "The same rule is already in force with this text, so this candidate changes nothing and settles on its own at the next apply. Nothing was withdrawn.",
    );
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
      if (restore) {
        await refuseUnlessWithdrawable(repositoryRoot, null);
        return restoreDurableInstructionCandidate({ repositoryRoot, candidateId });
      }
      const stored = await loadDurableInstructionCandidate({ repositoryRoot, candidateId });
      await refuseUnlessWithdrawable(repositoryRoot, stored);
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
