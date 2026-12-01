import { workforceAgentIdSchema } from "./common.js";

/**
 * Schema 19 stays as 0.76.0 shipped it, and what the knowledge records added since starts at
 * schema 20 (ADR-0687): a delivery's `adapter` and `decision`, a delivery with no agent, and the
 * `rule_profile` item kind. A reader of schema 19 therefore never meets a field it lacks, and a
 * schema 20 record always names its adapter and decision.
 */
export const knowledgeStoreBeforeV20 = {
  if: {
    properties: { schemaVersion: { type: "integer", maximum: 19 } },
    required: ["schemaVersion"],
  },
  then: {
    allOf: [
      {
        if: { properties: { type: { const: "knowledge.delivery.recorded" } }, required: ["type"] },
        then: {
          properties: {
            payload: {
              type: "object",
              properties: { agentId: workforceAgentIdSchema },
              propertyNames: { not: { enum: ["adapter", "decision"] } },
            },
          },
        },
      },
      {
        if: { properties: { type: { const: "knowledge.version.published" } }, required: ["type"] },
        then: {
          properties: {
            payload: {
              type: "object",
              properties: {
                itemChanges: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: { kind: { not: { const: "rule_profile" } } },
                  },
                },
              },
            },
          },
        },
      },
    ],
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
