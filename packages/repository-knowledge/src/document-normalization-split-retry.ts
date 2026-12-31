const refusedCall = Symbol("lervo.documentNormalizationCallRefused");

/**
 * ADR-0752: marks the error of a normalization call that its caller refused before the call
 * reached the provider, such as a spent turn quantum or an exhausted batch budget, or whose usage
 * its caller could not record. Asking again one document at a time would meet the same refusal, so
 * the compiler throws it unchanged.
 */
export function markDocumentNormalizationCallRefused(error: unknown): void {
  if (typeof error === "object" && error !== null && Object.isExtensible(error))
    Object.defineProperty(error, refusedCall, { value: true });
}

/**
 * Whether a failed multi-document shard is asked again one document at a time: only when the
 * provider was asked and failed or answered against the contract. An aborted compilation or a
 * refused call ends the shard with its error.
 */
export function splitsFailedNormalizationShard(
  error: unknown,
  documentCount: number,
  signal: AbortSignal,
): boolean {
  if (signal.aborted || documentCount === 1) return false;
  return !(typeof error === "object" && error !== null && refusedCall in error);
}
