/** Calls of a batch kept for its review: the review itself and the reading of dropped words. */
const NORMALIZATION_REVIEW_CALLS = 2;

/** How many of a batch's calls its generation may spend; below one, no batch can be finished. */
export function normalizationGenerationCalls(maximumProviderCalls: number): number {
  return maximumProviderCalls - NORMALIZATION_REVIEW_CALLS;
}
