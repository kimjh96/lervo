import {
  convergenceEvaluationContract,
  settledUnderEarlierContract,
} from "./evaluation-contract.js";

/**
 * What the repository's own verification refused, kept apart from what a reviewer rejected
 * (ADR-0920): a suite that passes again without the batch cannot tell a bad rewrite from a defect
 * in how Lervo applied a good one.
 */
export interface VerificationRefusal {
  /** ADR-0485: the evaluation logic that applied the rewrite and judged the failure. */
  evaluationContract: string;
  /** The suite command that failed, or null when its private result could not be read. */
  failedCommand: { suiteId: string; commandId: string } | null;
}

export function verificationRefusal(
  failure: { suiteId: string; commandId: string } | null,
): VerificationRefusal {
  return {
    evaluationContract: convergenceEvaluationContract(),
    failedCommand:
      failure === null ? null : { suiteId: failure.suiteId, commandId: failure.commandId },
  };
}

/** A refusal read back from stored state, or null when it is not one. */
export function storedVerificationRefusal(value: unknown): VerificationRefusal | null {
  if (typeof value !== "object" || value === null) return null;
  const { evaluationContract, failedCommand } = value as Partial<VerificationRefusal>;
  if (typeof evaluationContract !== "string") return null;
  if (failedCommand === null) return { evaluationContract, failedCommand };
  if (typeof failedCommand?.suiteId !== "string" || typeof failedCommand.commandId !== "string")
    return null;
  const { suiteId, commandId } = failedCommand;
  return { evaluationContract, failedCommand: { suiteId, commandId } };
}

/** Whether other Lervo logic settled the refusal, so the current logic judges the document anew. */
export function refusedByEarlierLogic({
  evaluationContract,
}: Pick<VerificationRefusal, "evaluationContract">): boolean {
  return settledUnderEarlierContract({ evaluationContract }, convergenceEvaluationContract());
}
