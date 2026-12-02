import type { FromSchema } from "json-schema-to-ts";
import { sha256Schema, timestampSchema, workforceAgentIdSchema } from "./common.js";

/**
 * Schema 21: ADR-0696, agents finish what they take. The `Stop` gate records each refusal, the
 * turn that ended after three, and a gate that could not check; event resume records the event
 * that ended a wait and the wake of a captured commitment's holder, and routing records a mention
 * redirected to the session holding its task.
 * Each record carries identifiers, enumerated names, and times only: never message, comment, or
 * commitment text, and a session only as `providerSessionDigest`.
 */
export const agentCommitmentEventTypes = [
  "agent.commitment.gated",
  "agent.commitment.unfinished",
  "agent.commitment.gate_unchecked",
  "agent.commitment.resumed",
  "agent.commitment.woken",
  "agent.commitment.wake_delivered",
  "room.mention.redirected",
] as const;

/** The events a commitment can wait on, as ADR-0696 part 2 names them. */
export const agentCommitmentWaitEvents = [
  "ci_completed",
  "review_commented",
  "pr_merged",
  "pr_closed",
  "tag_published",
  "room_answered",
] as const;

/**
 * Why the gate let a turn end unchecked: it could not read the store, keep its count, or read the
 * hosted launch records that name the session's agent.
 */
export const agentCommitmentGateUncheckedReasons = [
  "store_unreadable",
  "gate_state_unavailable",
  "launch_records_unreadable",
] as const;

/** An ADR-0693 memory item: one agent's entry on one subject. */
const itemId = { type: "string", pattern: "^memory_[a-f0-9]{24}$" } as const;
const itemIds = {
  type: "array",
  items: itemId,
  minItems: 1,
  maxItems: 16,
  uniqueItems: true,
} as const;
const workspaceId = { type: "string", pattern: "^wsp_[a-f0-9]{24}$" } as const;
const commit = { type: "string", pattern: "^[0-9a-f]{7,40}$" } as const;

/** The anchor a wait names, in the anchor check's shape: a pull request or a tag. */
const waitAnchor = {
  anyOf: [
    {
      type: "object",
      properties: {
        kind: { type: "string", const: "pull_request" },
        repository: { type: "string", pattern: "^[\\w.-]+/[\\w.-]+$", maxLength: 200 },
        number: { type: "integer", minimum: 1 },
        commit,
      },
      required: ["kind", "repository", "number"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        kind: { type: "string", const: "tag" },
        name: { type: "string", pattern: "^[\\w.-]{1,128}$" },
        commit,
      },
      required: ["kind", "name"],
      additionalProperties: false,
    },
  ],
} as const;

export const agentCommitmentGatedEventPayloadSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.lervo.dev/v0/agent-commitment-gated-event-payload.schema.json",
  type: "object",
  properties: {
    agentId: workforceAgentIdSchema,
    providerSessionDigest: sha256Schema,
    /** The actionable commitments the refusal named. */
    itemIds,
    /** Which refusal of the turn this is; the fourth `Stop` ends the turn instead. */
    refusal: { type: "integer", minimum: 1, maximum: 3 },
    occurredAt: timestampSchema,
  },
  required: ["agentId", "providerSessionDigest", "itemIds", "refusal", "occurredAt"],
  additionalProperties: false,
} as const;

export const agentCommitmentUnfinishedEventPayloadSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.lervo.dev/v0/agent-commitment-unfinished-event-payload.schema.json",
  type: "object",
  properties: {
    agentId: workforceAgentIdSchema,
    providerSessionDigest: sha256Schema,
    itemIds,
    occurredAt: timestampSchema,
  },
  required: ["agentId", "providerSessionDigest", "itemIds", "occurredAt"],
  additionalProperties: false,
} as const;

export const agentCommitmentGateUncheckedEventPayloadSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.lervo.dev/v0/agent-commitment-gate-unchecked-event-payload.schema.json",
  type: "object",
  properties: {
    /** Null only for `launch_records_unreadable`: no readable record names the session's agent. */
    agentId: { anyOf: [workforceAgentIdSchema, { type: "null" }] },
    providerSessionDigest: sha256Schema,
    reason: { type: "string", enum: agentCommitmentGateUncheckedReasons },
    occurredAt: timestampSchema,
  },
  required: ["agentId", "providerSessionDigest", "reason", "occurredAt"],
  oneOf: [
    {
      properties: { reason: { const: "launch_records_unreadable" }, agentId: { type: "null" } },
    },
    {
      properties: {
        reason: { enum: ["store_unreadable", "gate_state_unavailable"] },
        agentId: workforceAgentIdSchema,
      },
    },
  ],
  additionalProperties: false,
} as const;

export const agentCommitmentResumedEventPayloadSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.lervo.dev/v0/agent-commitment-resumed-event-payload.schema.json",
  type: "object",
  properties: {
    agentId: workforceAgentIdSchema,
    itemId,
    event: { type: "string", enum: agentCommitmentWaitEvents },
    anchor: { anyOf: [waitAnchor, { type: "null" }] },
    fromAgentId: { anyOf: [workforceAgentIdSchema, { type: "null" }] },
    conversationId: { anyOf: [workspaceId, { type: "null" }] },
    /** The room delivery that carries the event to the holding session. */
    deliveryId: { type: "string", pattern: "^[A-Za-z0-9_-]{1,64}$" },
    occurredAt: timestampSchema,
  },
  required: [
    "agentId",
    "itemId",
    "event",
    "anchor",
    "fromAgentId",
    "conversationId",
    "deliveryId",
    "occurredAt",
  ],
  // `room_answered` names the agent it waited on and no anchor; every other event its anchor.
  oneOf: [
    {
      properties: {
        event: { const: "room_answered" },
        anchor: { type: "null" },
        fromAgentId: workforceAgentIdSchema,
      },
    },
    {
      properties: {
        event: {
          enum: ["ci_completed", "review_commented", "pr_merged", "pr_closed", "tag_published"],
        },
        anchor: waitAnchor,
        fromAgentId: { type: "null" },
        conversationId: { type: "null" },
      },
    },
  ],
  additionalProperties: false,
} as const;

/**
 * A commitment Lervo captured from a turn after its `Stop`, with nothing to wait on, became its
 * holder's next turn. Recorded before the delivery, once per item version (`contentHash`).
 */
export const agentCommitmentWokenEventPayloadSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.lervo.dev/v0/agent-commitment-woken-event-payload.schema.json",
  type: "object",
  properties: {
    agentId: workforceAgentIdSchema,
    itemId,
    /** The item version the wake is for: a later version of the same item may wake again. */
    contentHash: sha256Schema,
    /** The room delivery that carries the wake to the holder's session. */
    deliveryId: { type: "string", pattern: "^[A-Za-z0-9_-]{1,64}$" },
    occurredAt: timestampSchema,
  },
  required: ["agentId", "itemId", "contentHash", "deliveryId", "occurredAt"],
  additionalProperties: false,
} as const;

/**
 * The holder's session took a recorded wake: the delivery under the wake record's `deliveryId`
 * succeeded. A wake record without one is delivered again, under the same ID.
 */
export const agentCommitmentWakeDeliveredEventPayloadSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.lervo.dev/v0/agent-commitment-wake-delivered-event-payload.schema.json",
  type: "object",
  properties: {
    agentId: workforceAgentIdSchema,
    itemId,
    contentHash: sha256Schema,
    /** The `deliveryId` of the `agent.commitment.woken` record it confirms. */
    deliveryId: { type: "string", pattern: "^[A-Za-z0-9_-]{1,64}$" },
    occurredAt: timestampSchema,
  },
  required: ["agentId", "itemId", "contentHash", "deliveryId", "occurredAt"],
  additionalProperties: false,
} as const;

export const roomMentionRedirectedEventPayloadSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.lervo.dev/v0/room-mention-redirected-event-payload.schema.json",
  type: "object",
  properties: {
    mentionId: { type: "string", pattern: "^mnt_[a-f0-9]{24}$" },
    fromWorkspaceId: workspaceId,
    toWorkspaceId: workspaceId,
    providerSessionDigest: sha256Schema,
    /** The commitments whose anchors the mention matched. */
    itemIds,
    occurredAt: timestampSchema,
  },
  required: [
    "mentionId",
    "fromWorkspaceId",
    "toWorkspaceId",
    "providerSessionDigest",
    "itemIds",
    "occurredAt",
  ],
  additionalProperties: false,
} as const;

export type AgentCommitmentGatedEventPayload = FromSchema<
  typeof agentCommitmentGatedEventPayloadSchema
>;
export type AgentCommitmentUnfinishedEventPayload = FromSchema<
  typeof agentCommitmentUnfinishedEventPayloadSchema
>;
export type AgentCommitmentGateUncheckedEventPayload = FromSchema<
  typeof agentCommitmentGateUncheckedEventPayloadSchema
>;
export type AgentCommitmentResumedEventPayload = FromSchema<
  typeof agentCommitmentResumedEventPayloadSchema
>;
export type AgentCommitmentWokenEventPayload = FromSchema<
  typeof agentCommitmentWokenEventPayloadSchema
>;
export type AgentCommitmentWakeDeliveredEventPayload = FromSchema<
  typeof agentCommitmentWakeDeliveredEventPayloadSchema
>;
export type RoomMentionRedirectedEventPayload = FromSchema<
  typeof roomMentionRedirectedEventPayloadSchema
>;
