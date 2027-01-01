import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { reviewKnowledgeJson } from "./provider-call.js";

type ReviewInput = Omit<Parameters<typeof reviewKnowledgeJson>[0], "prompt" | "retry">;
type Observed = Awaited<ReturnType<typeof reviewKnowledgeJson>>;

/**
 * What an observed answer says by its contract. An answer the contract refuses is asked for once
 * more with `retryPrompt`, in the same durable batch budget and outside the turn's quantum
 * (ADR-0752). Invalid bytes never become a result, even if that second call cannot be admitted.
 */
export async function parsedReviewAnswer<Result>(input: {
  review: ReviewInput;
  observed: Observed;
  retryPrompt: string;
  parse(value: unknown): Result;
}): Promise<{ observed: Observed; result: Result }> {
  try {
    return { observed: input.observed, result: input.parse(input.observed.value) };
  } catch (error) {
    if (
      !(error instanceof KnowledgeConvergenceRuntimeError) ||
      error.code !== "knowledge_semantic_review_invalid"
    )
      throw error;
    let observed;
    try {
      observed = await reviewKnowledgeJson({
        ...input.review,
        prompt: input.retryPrompt,
        retry: true,
      });
    } catch (retryError) {
      if (
        retryError instanceof KnowledgeConvergenceRuntimeError &&
        retryError.code === "normalization_budget_exceeded"
      )
        throw error;
      throw retryError;
    }
    return { observed, result: input.parse(observed.value) };
  }
}
