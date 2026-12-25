import { convergenceEvaluationContract } from "./evaluation-contract.js";

/**
 * What Lervo's own answer contract refused, kept apart from what a reviewer rejected (ADR-0952): the
 * answer can be bad, or the check can refuse a good one. A refusal therefore names the logic that
 * made it and lasts only as long as that logic, like a verification refusal (ADR-0920).
 */
export interface AnswerRefusal {
  /** ADR-0485: the evaluation logic whose contract refused the answer. */
  evaluationContract: string;
}

export function answerRefusal(): AnswerRefusal {
  return { evaluationContract: convergenceEvaluationContract() };
}

/** A refusal read back from stored state, or null when it is not one. */
export function storedAnswerRefusal(value: unknown): AnswerRefusal | null {
  if (typeof value !== "object" || value === null) return null;
  const { evaluationContract } = value as Partial<AnswerRefusal>;
  return typeof evaluationContract === "string" ? { evaluationContract } : null;
}
