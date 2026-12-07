// What one freshness review call is estimated to cost before it is made (ADR-0756). The cross-check
// judges a round against the candidate's remaining budget with it, and the independent assessment
// charges it for a call whose usage the provider did not report.
import type { ProviderOutputSchema } from "@lervo/schemas";

import { freshnessCallRequestBytes, type FreshnessCallSource } from "./freshness-generation.js";

/**
 * Tokens a call is charged whatever it sends. Each call starts a provider session, and its own
 * prompt and turns are charged with the request. On the 44 Claude generation calls whose request
 * was measured on 2026-12-07, a straight-line fit had an intercept of 3,718 tokens. With the
 * slope below, 7,381 tokens put every call under the line; this rounds that up.
 */
const ESTIMATED_TOKENS_PER_CALL = 7_500;
/** Tokens per request byte above the fixed part: 0.3716 fitted, rounded up. */
const ESTIMATED_TOKENS_PER_REQUEST_BYTE = 0.375;

/** The token estimate for one call of `bytes` request bytes. */
export function freshnessEstimatedCallTokens(bytes: number): number {
  return Math.ceil(ESTIMATED_TOKENS_PER_CALL + bytes * ESTIMATED_TOKENS_PER_REQUEST_BYTE);
}

/** The token estimate for one call, measured as the call sends it. */
export function freshnessEstimatedRequestTokens(request: {
  source: FreshnessCallSource;
  task: string;
  schema: ProviderOutputSchema;
  prompt: string;
}): number {
  return freshnessEstimatedCallTokens(freshnessCallRequestBytes(request));
}
