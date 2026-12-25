/**
 * ADR-0852 (schema 28): every knowledge query run. Digests, counts, and an enumerated outcome only;
 * never the purpose's text, a returned path, or a provider session ID.
 */
export const knowledgeQueryPayloadAllowlists = {
  "knowledge.query.answered": [
    "providerSessionDigest",
    "providerTurnDigest",
    "contextEventId",
    "purposeDigest",
    "outcome",
    "failureCode",
    "sourceCount",
    "durationMs",
  ],
} as const;
export const knowledgeQueryPayloadSchemas = {
  "knowledge.query.answered": "knowledgeQueryAnsweredEventPayload",
} as const;
