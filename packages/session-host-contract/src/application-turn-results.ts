/**
 * The result of the core link's `turn.summary` command: what the core recorded about a hosted
 * session's turns (Lervo ADE sessions, "The turn summary").
 */
import type { FromSchema } from "json-schema-to-ts";

const countSchema = { type: "integer", minimum: 0 } as const;

/**
 * One turn as the core recorded it (Lervo ADE sessions, "The turn summary"): what Lervo gave the
 * agent, what the agent's searches found and what it cited, what changed, and what the turn used.
 * Every field comes from the repository's records; a turn the core did not record is null.
 */
export const turnSummarySchema = {
  title: "TurnSummary",
  type: "object",
  required: ["given", "searched", "cited", "outcome"],
  properties: {
    /**
     * Documents Lervo selected for the turn, the workstream revision it gave, and the owner rules
     * the knowledge store recorded for it (ADR-0687 delivery): `prepared` rules delivered during
     * the turn, `omitted` rules a delivery's character budget cut and the turn never received, and
     * `reached` rules the provider's transcript shows reaching the model, present only when the session's adapter can observe that. `atLaunch` counts the
     * rules a hosted launch put in the session's system prompt (ADR-0728), apart from `prepared`,
     * present only when there were some. A rule not yet due, by
     * scope or by action, is neither. The counts say delivered, never applied.
     */
    given: {
      type: "object",
      required: ["documents"],
      properties: {
        documents: countSchema,
        workstreamRevision: countSchema,
        ownerRules: {
          type: "object",
          required: ["prepared", "omitted"],
          properties: {
            prepared: countSchema,
            omitted: countSchema,
            reached: countSchema,
            atLaunch: countSchema,
          },
        },
      },
    },
    /** Documents the agent's own Lervo searches found, with the first paths. */
    searched: {
      type: "object",
      required: ["documents", "paths"],
      properties: {
        documents: countSchema,
        paths: { type: "array", maxItems: 10, items: { type: "string", maxLength: 512 } },
      },
    },
    /** References to documents the agent's answer made, as Stop observed them. */
    cited: countSchema,
    outcome: {
      type: "object",
      required: ["repositoryChanged", "completion"],
      properties: {
        repositoryChanged: { type: "boolean" },
        changedPaths: countSchema,
        workstreamRevision: countSchema,
        /** `allowed`, `blocked`, or `not_checked`, as the turn's observation says. */
        completion: { type: "string", maxLength: 32 },
        /** How a turn without a Stop hook ended, such as `next_prompt`. */
        ending: { type: "string", maxLength: 32 },
        /**
         * Event schema 17 (ADR-0669): the turn's change was not observed, so `repositoryChanged`
         * is false without meaning unchanged; show the change as unobserved.
         */
        repositoryObservation: { const: "unobserved" },
      },
    },
    /** The provider-reported usage of the turn's results, with a list-price cost when known. */
    usage: {
      type: "object",
      required: ["inputTokens", "cachedInputTokens", "outputTokens"],
      properties: {
        inputTokens: countSchema,
        cachedInputTokens: countSchema,
        outputTokens: countSchema,
        costUsd: { type: "number", minimum: 0 },
      },
    },
  },
} as const;

/** How many turns one `turn.summary` request asks for at most. */
export const TURN_SUMMARY_MAX_TURNS = 20;

/** `turn.summary`: each requested turn's summary, in the order asked, or null. */
export const turnSummaryResultSchema = {
  title: "TurnSummaryResult",
  type: "object",
  required: ["turns"],
  properties: {
    turns: {
      type: "array",
      maxItems: TURN_SUMMARY_MAX_TURNS,
      items: { oneOf: [turnSummarySchema, { type: "null" }] },
    },
  },
} as const;

export type TurnSummary = FromSchema<typeof turnSummarySchema>;
export type TurnSummaryResult = FromSchema<typeof turnSummaryResultSchema>;
