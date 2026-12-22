import { KnowledgeProviderAvailabilityError } from "@lervo/repository-knowledge-compiler";
import type { ProviderCliSkipReason } from "@lervo/sync-contract";

/**
 * The skip reason for a probe failure that leaves one provider unprobed for now: an availability
 * pause, or a delegation whose admission-probe budget is spent until its window closes. Null means
 * the failure keeps its original scope and the caller rethrows it.
 */
export function providerCliProbeSkipReason(
  error: unknown,
): Extract<ProviderCliSkipReason, "provider_paused" | "probe_budget_spent"> | null {
  if (error instanceof KnowledgeProviderAvailabilityError) return "provider_paused";
  if (!(error instanceof Error) || !("code" in error)) return null;
  if (error.code === "knowledge_provider_paused") return "provider_paused";
  if (error.code === "normalization_budget_exceeded") return "probe_budget_spent";
  return null;
}
