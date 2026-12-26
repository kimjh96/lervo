import { listDurableInstructionCandidates } from "@lervo/repository-knowledge";

import { assertNotKnowledgeStoreView } from "./knowledge-store-view-location.js";
import { checkoutOnBaseBranch } from "./checkout-base-branch.js";
import { applyDurableInstructionCandidate } from "./durable-instruction-apply.js";
import { instructionCandidateApplyAuthority } from "./instruction-candidate-apply-authority.js";
import { noticeInstructionCapacityHold, withCapacityHold } from "./instruction-capacity-hold.js";
import { readKnowledgeOwnerWriteRoute } from "./knowledge-write-route.js";
import {
  instructionApplyFailureCode,
  nextInstructionApplyFailure,
  readInstructionApplyFailures,
  writeInstructionApplyFailures,
  type InstructionApplyFailure,
} from "./instruction-apply-failures.js";
import type { OwnerRuleApplyReport } from "./owner-turn-step-failures.js";

export interface InstructionCandidateApplyResult extends OwnerRuleApplyReport {
  /** Candidates whose rule is in force now; one settled without a rule is in neither count. */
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
 * full rule folder refuses is reported in the learned notice when its hold begins (#834). Every
 * stored candidate is attempted each cycle: nothing parks it (ADR-0687 removed capacity parking,
 * because once the store holds the rules no folder bounds them). A checkout whose event writer
 * cannot write the store yet records `knowledge_writer_upgrade_pending` and retries next cycle.
 */
export async function applyStoredInstructionCandidates(input: {
  repositoryRoot: string;
  now: () => Date;
}): Promise<InstructionCandidateApplyResult> {
  await assertNotKnowledgeStoreView(input.repositoryRoot, "Owner-rule intake");
  const result: InstructionCandidateApplyResult = { applied: 0, deferred: 0 };
  const authority = await instructionCandidateApplyAuthority(input.repositoryRoot);
  if (authority.status === "owner_elsewhere") return result;
  const candidates = await listDurableInstructionCandidates(input.repositoryRoot);
  // ADR-0610: off the base branch every candidate waits, so no rule lands in the owner's work. A
  // rule the store holds touches no checkout bytes, so only the repository route waits.
  const route =
    candidates.length === 0
      ? null
      : await readKnowledgeOwnerWriteRoute(input.repositoryRoot).catch(() => null);
  if (
    (route === null || route.route === "repository") &&
    !(await checkoutOnBaseBranch(input.repositoryRoot)).onBase
  )
    return { applied: 0, deferred: candidates.length };
  const previous = await readInstructionApplyFailures(input.repositoryRoot);
  const failures = new Map<string, InstructionApplyFailure>();
  for (const candidate of candidates) {
    const prior = previous.get(candidate.candidateId);
    try {
      const settled = await applyDurableInstructionCandidate({
        repositoryRoot: input.repositoryRoot,
        candidateId: candidate.candidateId,
        now: input.now(),
      });
      if (settled.status !== "not_applied") result.applied += 1;
      if (settled.placementMarkUnkept !== undefined)
        result.placementMarkUnkept = settled.placementMarkUnkept;
    } catch (error) {
      result.deferred += 1;
      const failure = withCapacityHold(
        prior,
        nextInstructionApplyFailure(
          prior,
          instructionApplyFailureCode(error),
          input.now().toISOString(),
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
