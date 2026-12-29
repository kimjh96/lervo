// What one freshness review call is estimated to cost before it is made (ADR-0756). The cross-check
// judges a round against the candidate's remaining budget with it, and the independent assessment
// charges it for a call whose usage the provider did not report.
import type { ProviderOutputSchema } from "@lervo/schemas";

import { freshnessCallRequestBytes, type FreshnessCallSource } from "./freshness-generation.js";
import { estimatedCallTokens } from "./provider-call-tokens.js";

/** The token estimate for one call, measured as the call sends it. */
export function freshnessEstimatedRequestTokens(request: {
  source: FreshnessCallSource;
  task: string;
  schema: ProviderOutputSchema;
  prompt: string;
}): number {
  return estimatedCallTokens(freshnessCallRequestBytes(request));
}
