import { workforceAgentIdSchema } from "./common.js";
import { documentProposalEndReasons, knowledgeStoreItemKindsV20 } from "./knowledge-store-event.js";

/**
 * Schema 19 stays exactly as 0.76.0 shipped it, and what the knowledge records added since starts
 * at schema 20 (ADR-0687, ADR-0692): a delivery's `adapter` and `decision`, a delivery with no
 * agent, and the `rule_profile` item kind. The payload schema ignores the envelope version, so
 * these envelope conditions keep 20's additions out of 19 and require the delivery's fields from
 * 20, as `terminalTurnObservedBeforeV17` does for 17.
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
        // An item kind appears only in a version's `itemChanges`.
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

/** A payload condition: `type` is one of the knowledge store's event types. */
function whenType(type: string, payload: Record<string, unknown>) {
  return {
    if: { properties: { type: { const: type } }, required: ["type"] },
    then: { properties: { payload: { type: "object", ...payload } } },
  } as const;
}

/**
 * Schema 20 stays as 0.77.0 shipped it, and what agent memory adds starts at schema 21 (ADR-0693):
 * the memory fields of a delivery, an observation, and an acknowledgement, the `recall` trigger,
 * and item kinds beyond schema 20's closed set. Convergence proposals (ADR-0687) add the
 * `canonicalization` proposal kind at 21 too. From 21 a reader admits any kind of the pattern,
 * so a later kind folds as an opaque item; up to 20 the set stays closed.
 */
export const knowledgeStoreBeforeV21 = {
  if: {
    properties: { schemaVersion: { type: "integer", maximum: 20 } },
    required: ["schemaVersion"],
  },
  then: {
    allOf: [
      whenType("knowledge.delivery.recorded", {
        properties: { trigger: { not: { const: "recall" } } },
        propertyNames: { not: { enum: ["selectedMemoryIds", "loadedMemory", "omittedMemory"] } },
      }),
      whenType("knowledge.delivery.observed", {
        propertyNames: { not: { enum: ["observedMemoryIds", "unknownMemoryIds"] } },
      }),
      whenType("knowledge.delivery.acknowledged", {
        propertyNames: { not: { const: "appliedMemoryIds" } },
      }),
      whenType("knowledge.proposal.recorded", {
        properties: { kind: { not: { const: "canonicalization" } } },
      }),
      whenType("knowledge.version.published", {
        properties: {
          itemChanges: {
            type: "array",
            items: {
              type: "object",
              properties: { kind: { enum: knowledgeStoreItemKindsV20 } },
            },
          },
        },
      }),
    ],
  },
} as const;

/**
 * Schema 22 stays as 0.86 shipped it, and the `launch` trigger of a delivery starts at schema 23
 * (ADR-0728): the owner rules a hosted launch put in the session's system prompt, recorded as
 * loaded there rather than at a session start.
 */
export const knowledgeStoreBeforeV23 = {
  if: {
    properties: { schemaVersion: { type: "integer", maximum: 22 } },
    required: ["schemaVersion"],
  },
  then: whenType("knowledge.delivery.recorded", {
    properties: { trigger: { not: { const: "launch" } } },
  }),
} as const;

/**
 * Schema 23 stays as 0.91 shipped it, and a delivery's memory measures start at schema 24
 * (ADR-0726, agent memory performance): the characters of memory a delivery gave, and the wall and
 * CPU time its hook spent reading and selecting memory.
 */
export const knowledgeStoreBeforeV24 = {
  if: {
    properties: { schemaVersion: { type: "integer", maximum: 23 } },
    required: ["schemaVersion"],
  },
  then: whenType("knowledge.delivery.recorded", {
    propertyNames: { not: { enum: ["memoryCharacters", "memorySelection"] } },
  }),
} as const;

/**
 * ADR-0855: a `failed_open` action check names its cause, carries the check's ID, and a check that
 * finished after its deadline records its late outcome. Nothing below 29 may carry them.
 */
export const knowledgeStoreBeforeV29 = {
  if: {
    properties: { schemaVersion: { type: "integer", maximum: 28 } },
    required: ["schemaVersion"],
  },
  then: whenType("knowledge.action.checked", {
    propertyNames: { not: { enum: ["failedOpenCause", "lateOutcome", "checkId"] } },
  }),
} as const;

/**
 * ADR-0853: a delivery lists the form of every rule its answer carried and the kind of each call it
 * answered. Nothing below 31 may carry them.
 */
export const knowledgeStoreBeforeV31 = {
  if: {
    properties: { schemaVersion: { type: "integer", maximum: 30 } },
    required: ["schemaVersion"],
  },
  then: whenType("knowledge.delivery.recorded", {
    propertyNames: { not: { enum: ["ruleForms", "callKinds", "contextStartedAt"] } },
  }),
} as const;

/**
 * ADR-1021: a delivery names which context of its session the answer went to. Nothing below 34 may
 * carry it.
 */
export const knowledgeStoreBeforeV34 = {
  if: {
    properties: { schemaVersion: { type: "integer", maximum: 33 } },
    required: ["schemaVersion"],
  },
  then: whenType("knowledge.delivery.recorded", {
    propertyNames: { not: { enum: ["subagentDigest"] } },
  }),
} as const;

/**
 * ADR-1181: a proposal can end without a commit or a session, with its reason, the bytes it held,
 * and the proposal that goes on with them. Nothing below 35 may carry it.
 */
export const knowledgeStoreBeforeV35 = {
  if: {
    properties: { schemaVersion: { type: "integer", maximum: 34 } },
    required: ["schemaVersion"],
  },
  then: whenType("knowledge.proposal.recorded", {
    properties: {
      state: { not: { const: "ended" } },
      reasonCode: { not: { enum: documentProposalEndReasons } },
    },
    propertyNames: { not: { enum: ["baseHash", "contentHash", "nextProposalId"] } },
  }),
} as const;
