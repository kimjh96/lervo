import { listDurableInstructionCandidates } from "@lervo/repository-knowledge";

import { checkoutOnBaseBranch } from "./checkout-base-branch.js";
import { applyDurableInstructionCandidate } from "./durable-instruction-apply.js";
import { instructionCapacityParking, layoutCapacityFailure } from "./instruction-apply-capacity.js";
import { instructionCandidateApplyAuthority } from "./instruction-candidate-apply-authority.js";
import { noticeInstructionCapacityHold, withCapacityHold } from "./instruction-capacity-hold.js";
import {
  instructionApplyFailureCode,
  nextInstructionApplyFailure,
  readInstructionApplyFailures,
  writeInstructionApplyFailures,
  type InstructionApplyFailure,
} from "./instruction-apply-failures.js";

export interface InstructionCandidateApplyResult {
  applied: number;
  /** Candidates left for a later cycle, for example while a rule commit is pending. */
  deferred: number;
}

/**
 * ADR-0561: on the convergence owner, or a single host, the resident applies every stored
 * candidate. A candidate exists only after its fidelity check or independent cross-check passed,
 * whatever the rule's risk or authority, so nothing here waits for the owner. Both the CLI host and
 * the node-runtime worker call this, so every host behaves the same (ADR-0594). A candidate that
 * fails stays for the next cycle, and its failure code is recorded for attention. A candidate the
 * layout refused waits until the layout's capacity hash changes, or for an hour (#762). A candidate
 * the full rule folder refuses is reported in the learned notice when its hold begins (#834).
 */
export async function applyStoredInstructionCandidates(input: {
  repositoryRoot: string;
  now: () => Date;
}): Promise<InstructionCandidateApplyResult> {
  const result: InstructionCandidateApplyResult = { applied: 0, deferred: 0 };
  const authority = await instructionCandidateApplyAuthority(input.repositoryRoot);
  if (authority.status === "owner_elsewhere") return result;
  const candidates = await listDurableInstructionCandidates(input.repositoryRoot);
  // ADR-0610: off the base branch every candidate waits, so no rule lands in the owner's work.
  if (!(await checkoutOnBaseBranch(input.repositoryRoot)).onBase)
    return { applied: 0, deferred: candidates.length };
  const previous = await readInstructionApplyFailures(input.repositoryRoot);
  const failures = new Map<string, InstructionApplyFailure>();
  const capacity = instructionCapacityParking(input.repositoryRoot, input.now);
  for (const candidate of candidates) {
    const prior = previous.get(candidate.candidateId);
    // #762: the layout that refused it is unchanged, so another attempt would fail the same way.
    if (await capacity.parked(prior).catch(() => false)) {
      result.deferred += 1;
      failures.set(candidate.candidateId, prior!);
      continue;
    }
    try {
      await applyDurableInstructionCandidate({
        repositoryRoot: input.repositoryRoot,
        candidateId: candidate.candidateId,
        now: input.now(),
      });
      capacity.attempted();
      result.applied += 1;
    } catch (error) {
      capacity.attempted();
      result.deferred += 1;
      const code = instructionApplyFailureCode(error);
      const failure = withCapacityHold(
        prior,
        nextInstructionApplyFailure(
          prior,
          code,
          input.now().toISOString(),
          layoutCapacityFailure(code) ? await capacity.current().catch(() => undefined) : undefined,
        ),
      );
      failures.set(candidate.candidateId, failure);
      // #834: a rule the full folder refuses is reported per hold; a lost notice blocks nothing.
      await noticeInstructionCapacityHold({
        repositoryRoot: input.repositoryRoot,
        candidate,
        failure,
      }).catch(() => undefined);
    }
  }
  // Recording is diagnostic only; failing to write it never blocks the next cycle.
  if (failures.size > 0 || previous.size > 0)
    await writeInstructionApplyFailures(input.repositoryRoot, failures).catch(() => undefined);
  return result;
}
