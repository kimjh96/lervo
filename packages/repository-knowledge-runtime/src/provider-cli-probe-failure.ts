import { KnowledgeProviderAvailabilityError } from "@lervo/repository-knowledge-compiler";

/**
 * Failures that leave one provider unprobed for now: an availability pause, or a delegation whose
 * admission-probe budget is spent until its window closes. Other failures keep their original scope.
 */
export function providerCliProbeSkipped(error: unknown): boolean {
  return (
    error instanceof KnowledgeProviderAvailabilityError ||
    (error instanceof Error &&
      "code" in error &&
      (error.code === "knowledge_provider_paused" ||
        error.code === "normalization_budget_exceeded"))
  );
}
