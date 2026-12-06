import { sha256Schema, timestampSchema, workforceAgentIdSchema } from "./common.js";

/**
 * Schema 23 (pli_c15a8772): at each turn's end, the owner rules whose scope selects a path the
 * turn wrote, split by whether the session held each one in full when it wrote. Rule IDs, counts,
 * digests, and enumerated reasons only: never rule text, a path, or a provider session ID.
 */
export const knowledgeTurnEventTypes = ["knowledge.turn.rules_checked"] as const;

const ruleId = { type: "string", pattern: "^[a-z]+_[a-f0-9]{24}$" } as const;
const count = { type: "integer", minimum: 0 } as const;

export const knowledgeTurnRulesCheckedEventPayloadSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.lervo.dev/v0/knowledge-turn-rules-checked-event-payload.schema.json",
  type: "object",
  additionalProperties: false,
  properties: {
    /** sha256 of the provider session ID, as `knowledge.delivery.recorded` names the session. */
    sessionDigest: sha256Schema,
    /** `null` for a session no Lervo agent identity names. */
    agentId: { anyOf: [workforceAgentIdSchema, { type: "null" }] },
    adapter: { type: "string", pattern: "^[a-z][a-z0-9-]{0,31}$" },
    /** sha256 of the provider session ID and the time the turn's first write was checked. */
    turnDigest: sha256Schema,
    /**
     * `stop` for a Stop hook; `next_prompt` for a turn whose Stop never ran; `abandoned` for one
     * whose session sent neither, ended when newer turns needed the room.
     */
    endedBy: { enum: ["stop", "next_prompt", "abandoned"] },
    /** The store version at the turn's last checked write. */
    version: { type: "integer", minimum: 0 },
    /** Distinct paths the turn's checked writes wrote; the paths stay on the host. */
    writtenPaths: count,
    /** Writes whose pre-tool hook did not finish, so they ran without a check. */
    uncheckedWrites: count,
    /** Rules the session held in full at every write their scope selected. */
    heldRuleIds: { type: "array", maxItems: 256, uniqueItems: true, items: ruleId },
    /** Rules the session did not hold in full at some write their scope selected, and why. */
    missingRules: {
      type: "array",
      maxItems: 256,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          itemId: ruleId,
          reason: { enum: ["not_received", "older_text", "title_only"] },
        },
        required: ["itemId", "reason"],
      },
    },
    /** Distinct selected rules beyond the 64 one record names, counted and not named. */
    uncountedRules: count,
    occurredAt: timestampSchema,
  },
  required: [
    "sessionDigest",
    "agentId",
    "adapter",
    "turnDigest",
    "endedBy",
    "version",
    "writtenPaths",
    "uncheckedWrites",
    "heldRuleIds",
    "missingRules",
    "uncountedRules",
    "occurredAt",
  ],
} as const;
