import type { FromSchema } from "json-schema-to-ts";

import { eventIdSchema, sha256Schema } from "./common.js";

/**
 * Schema 28 (ADR-0852, section 5): every `lervo knowledge query` run, whatever it came to. Digests,
 * counts, and enumerated outcomes only: never the purpose's text, a returned path, or a provider
 * session ID.
 */
export const knowledgeQueryEventTypes = ["knowledge.query.answered"] as const;

/** What a query run came to; `failed` names its fixed code in `failureCode`. */
export const knowledgeQueryOutcomes = [
  "answered",
  "no_sources",
  "context_budget_exceeded",
  "failed",
] as const;

const nullableDigest = { anyOf: [sha256Schema, { type: "null" }] } as const;

export const knowledgeQueryAnsweredEventPayloadSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.lervo.dev/v0/knowledge-query-answered-event-payload.schema.json",
  title: "Lervo knowledge query answered event payload",
  type: "object",
  additionalProperties: false,
  properties: {
    /** The session's digest, as the turn's prepared context names it; null outside a known turn. */
    providerSessionDigest: nullableDigest,
    /** The turn's digest; null when the provider names no turn or the run had no known turn. */
    providerTurnDigest: nullableDigest,
    /** The turn's `terminal.context.prepared` event; null outside a known turn. */
    contextEventId: { anyOf: [eventIdSchema, { type: "null" }] },
    /** sha256 of the purpose sentence as given; the sentence stays on the host. */
    purposeDigest: sha256Schema,
    outcome: { type: "string", enum: knowledgeQueryOutcomes },
    /** The fixed code of a failed run, such as `knowledge_query_store_busy`; null otherwise. */
    failureCode: {
      anyOf: [{ type: "string", pattern: "^[a-z][a-z0-9_]{0,95}$" }, { type: "null" }],
    },
    /** The sources the run returned; 0 for every outcome but `answered`. */
    sourceCount: { type: "integer", minimum: 0 },
    /** From the accepted arguments to the outcome, in whole milliseconds. */
    durationMs: { type: "integer", minimum: 0 },
  },
  required: [
    "providerSessionDigest",
    "providerTurnDigest",
    "contextEventId",
    "purposeDigest",
    "outcome",
    "failureCode",
    "sourceCount",
    "durationMs",
  ],
  allOf: [
    {
      if: { properties: { outcome: { const: "failed" } }, required: ["outcome"] },
      then: { properties: { failureCode: { type: "string" }, sourceCount: { const: 0 } } },
      else: { properties: { failureCode: { type: "null" } } },
    },
    {
      if: { properties: { outcome: { const: "answered" } }, required: ["outcome"] },
      then: { properties: { sourceCount: { type: "integer", minimum: 1 } } },
      else: { properties: { sourceCount: { const: 0 } } },
    },
    {
      // A run inside a known turn names its session and context together.
      if: { properties: { contextEventId: { type: "string" } }, required: ["contextEventId"] },
      then: { properties: { providerSessionDigest: sha256Schema } },
      else: {
        properties: {
          providerSessionDigest: { type: "null" },
          providerTurnDigest: { type: "null" },
        },
      },
    },
  ],
} as const;

export type KnowledgeQueryAnsweredEventPayload = FromSchema<
  typeof knowledgeQueryAnsweredEventPayloadSchema
>;
