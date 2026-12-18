import { ContextQualityError } from "@lervo/context";
import { RepositoryKnowledgeError, type KnowledgeQueryResult } from "@lervo/repository-knowledge";

/** What the query's retrieval came to: its result, or the fixed code of why it was not prepared. */
export type KnowledgeQueryRetrieval =
  | { status: "completed"; result: KnowledgeQueryResult }
  | { status: "unavailable"; reasonCode: string; reason: string };

/**
 * Retrieval that stops with a fixed code, such as its preparation budget on a busy host or a
 * knowledge write in progress, leaves the owner rules and the rest of the query standing: the
 * recommendations are named as not prepared instead of failing the whole command. Any other error,
 * including a context-quality contract violation, is a defect and still fails it.
 */
export async function knowledgeQueryRetrieval(
  prepare: () => Promise<KnowledgeQueryResult>,
): Promise<KnowledgeQueryRetrieval> {
  try {
    return { status: "completed", result: await prepare() };
  } catch (error) {
    // Only the budget is a condition of the host; any other context-quality code is a defect.
    if (error instanceof ContextQualityError && error.code === "context_budget_exceeded")
      return {
        status: "unavailable",
        reasonCode: error.code,
        reason:
          "Retrieval did not fit its preparation time or host capacity, as happens on a busy host. Run the query again for the recommendations.",
      };
    if (error instanceof RepositoryKnowledgeError)
      return { status: "unavailable", reasonCode: error.code, reason: error.message };
    throw error;
  }
}
