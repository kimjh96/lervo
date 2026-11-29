/** ADR-0669: a cached-base turn keeps digests, closed codes, and times only. */
export const terminalUnobservedTurnPayloadAllowlists = {
  "terminal.turn.cached_base_observed": [
    "observationId",
    "providerSessionDigest",
    "contextStatus",
    "baseDeliveryReason",
    "baseContentDigest",
    "basePreparedAt",
    "baseDeliveredAt",
    "providerInjectionStatus",
    "providerUseStatus",
    "ending",
    "repositoryObservation",
    "repositoryUnobservedReason",
  ],
} as const;
export const terminalUnobservedTurnPayloadSchemas = {
  "terminal.turn.cached_base_observed": "terminalTurnCachedBaseObservedEventPayload",
} as const;
