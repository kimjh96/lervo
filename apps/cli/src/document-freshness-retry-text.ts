import type { HeldFreshnessCandidate } from "@lervo/repository-knowledge-runtime";

/** When a held candidate's cross-check runs next and what it waits for; null when no time is set. */
export function documentFreshnessRetryText(
  candidate: Pick<HeldFreshnessCandidate, "retryAt" | "waitsForDailyBudget">,
): string | null {
  if (candidate.retryAt === null) return null;
  if (candidate.waitsForDailyBudget === null)
    return `${candidate.retryAt} or later (whether the daily budget can pay for it is unknown)`;
  return candidate.waitsForDailyBudget
    ? `${candidate.retryAt}, when the daily budget renews`
    : candidate.retryAt;
}
