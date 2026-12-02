import { sha256Schema, timestampSchema, workforceAgentIdSchema } from "./common.js";

/**
 * Schema 21 (ADR-0693 decision 4): what followed on an agent memory entry's subject in a turn the
 * entry reached. Records start before any judgment uses them; an effect only ever makes a
 * candidate for the independent cross-check. Identifiers, digests, and enumerated outcomes only:
 * never memory text, check output, or a provider session id.
 */
export const agentMemoryEventTypes = ["knowledge.memory.effect_recorded"] as const;

export const knowledgeMemoryEffectRecordedEventPayloadSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.lervo.dev/v0/knowledge-memory-effect-recorded-event-payload.schema.json",
  type: "object",
  additionalProperties: false,
  properties: {
    itemId: { type: "string", pattern: "^memory_[a-f0-9]{24}$" },
    agentId: workforceAgentIdSchema,
    /** sha256 of the provider session id, as deliveries name the session. */
    sessionDigest: sha256Schema,
    /** The turn's work digest, as captured entries name their source turn. */
    workDigest: sha256Schema,
    /** The turn's verification steps: all passed, any failed, none ran, or some without an outcome. */
    checks: { enum: ["passed", "failed", "none", "unknown"] },
    /** Whether the turn received a correction on the entry's subject. */
    corrected: { type: "boolean" },
    /** Whether the turn reverted a commit the entry rests on. */
    reverted: { type: "boolean" },
    occurredAt: timestampSchema,
  },
  required: [
    "itemId",
    "agentId",
    "sessionDigest",
    "workDigest",
    "checks",
    "corrected",
    "reverted",
    "occurredAt",
  ],
} as const;
