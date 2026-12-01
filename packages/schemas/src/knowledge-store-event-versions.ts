import { workforceAgentIdSchema } from "./common.js";

/**
 * Schema 19 stays exactly as 0.76.0 shipped it, and what the knowledge records added since starts
 * at schema 20 (ADR-0687, ADR-0692): a delivery's `adapter` and `decision`, and a delivery with no
 * agent. The payload schema ignores the envelope version, so these envelope conditions keep 20's
 * fields out of 19 and require them from 20, as `terminalTurnObservedBeforeV17` does for 17.
 */
export const knowledgeStoreBeforeV20 = {
  if: {
    properties: {
      type: { const: "knowledge.delivery.recorded" },
      schemaVersion: { type: "integer", maximum: 19 },
    },
    required: ["type", "schemaVersion"],
  },
  then: {
    properties: {
      payload: {
        type: "object",
        properties: { agentId: workforceAgentIdSchema },
        propertyNames: { not: { enum: ["adapter", "decision"] } },
      },
    },
  },
} as const;

export const knowledgeStoreFromV20 = {
  if: {
    properties: {
      type: { const: "knowledge.delivery.recorded" },
      schemaVersion: { type: "integer", minimum: 20 },
    },
    required: ["type", "schemaVersion"],
  },
  then: {
    properties: {
      payload: {
        type: "object",
        properties: { adapter: { type: "string" }, decision: { type: "string" } },
        required: ["adapter", "decision"],
      },
    },
  },
} as const;
