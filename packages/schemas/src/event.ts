import { knowledgeMaintenanceEventTypes } from "./knowledge-maintenance-event.js";
import type { FromSchema } from "json-schema-to-ts";

import {
  eventIdSchema,
  projectIdSchema,
  providerSchema,
  runIdSchema,
  sessionIdSchema,
  sha256Schema,
  timestampSchema,
} from "./common.js";
import { documentFreshnessEventTypes } from "./document-freshness-event.js";
import { instructionCaptureEventTypes } from "./instruction-capture-event.js";
import { hostedSessionEventTypes } from "./hosted-session-event.js";
import { terminalBaseDeliveryEventTypes } from "./terminal-base-delivery-event.js";
import {
  roomEventTypes,
  roomExchangeHoldEventTypes,
  roomMentionFailedBeforeV21,
} from "./room-event.js";
import { agentCommitmentEventTypes } from "./agent-commitment-event.js";
import { coordinationEventTypes, leaseNarrowingEventTypes } from "./coordination-event.js";
import { knowledgeStoreEventTypes } from "./knowledge-store-event.js";
import { agentMemoryEventTypes } from "./agent-memory-event.js";
import {
  knowledgeStoreBeforeV20,
  knowledgeStoreFromV20,
  knowledgeStoreBeforeV21,
  knowledgeStoreBeforeV23,
  knowledgeStoreBeforeV24,
  knowledgeStoreBeforeV29,
  knowledgeStoreBeforeV31,
  knowledgeStoreBeforeV34,
  knowledgeStoreBeforeV35,
} from "./knowledge-store-event-versions.js";
import { agentContextPromotedBeforeV16 } from "./agent-context-event.js";
import {
  terminalTurnObservedBeforeV17,
  terminalUnobservedTurnEventTypes,
} from "./terminal-unobserved-turn-event.js";
import { planLedgerEventTypes } from "./plan-ledger-event.js";
import { workRecordEventTypes } from "./work-record-event.js";
import { knowledgeTurnEventTypes } from "./knowledge-turn-event.js";
import { knowledgeQueryEventTypes } from "./knowledge-query-event.js";
import { resourceUsageBeforeV11 } from "./resource-usage-event.js";
import {
  terminalContextPreparedBeforeV15,
  terminalContextPreparedBeforeV27,
  terminalTurnObservedBeforeV12,
  terminalTurnObservedBeforeV28,
  terminalTurnObservedBeforeV32,
} from "./terminal-observation-event.js";
import {
  executionStagesObservedBeforeV13,
  executionStagesObservedBeforeV25,
  executionStagesObservedBeforeV33,
} from "./execution-observability-event.js";
import { providerCliRejectedBeforeV26 } from "./provider-cli-event.js";

export const eventTypesV1 = [
  "run.requested",
  "run.resolved",
  "run.completed",
  "run.failed",
  "context.recommended",
  "context.selected",
  "document.loaded",
  "context.injected",
  "adapter.result.captured",
  "context.referenced",
  "context.invalidated",
  "context.published",
  "handoff.created",
  "adapter.started",
  "adapter.stopped",
  "capability.requested",
  "capability.decided",
  "capability.activated",
  "capability.recommended",
  "capability.selected",
  "capability.loaded",
  "capability.invoked",
  "capability.completed",
  "tool.called",
  "command.executed",
  "file.changed",
  "skill.resolved",
  "skill.invoked",
  "skill.completed",
  "verification.started",
  "verification.completed",
  "deliberation.started",
  "deliberation.artifact.recorded",
  "deliberation.artifact.publication_failed",
  "deliberation.completed",
  // Historical development-pattern events retained for stored-event validation.
  "development.pattern.observed",
  "development.pattern.transitioned",
  "development.pattern.evaluation.registered",
  "development.pattern.effect.observed",
  "knowledge.candidate.created",
  "knowledge.candidate.reviewed",
  "knowledge.reconciliation.reviewed",
  "knowledge.verified",
  "knowledge.stale.detected",
  "knowledge.materialization.applied",
  "state.pruned",
  "terminal.integration.applied",
  "terminal.context.prepared",
  "terminal.turn.declared",
  "terminal.reference.observed",
  "terminal.turn.observed",
  "workstream.snapshot.recorded",
  "agent.registered",
  "agent.identity.changed",
  "agent.status.changed",
  "assignment.created",
  "assignment.claimed",
  "assignment.lease.renewed",
  "assignment.handoff.recorded",
  "assignment.handoff.acknowledged",
  "assignment.cancelled",
  "assignment.completion.prepared",
  "assignment.completion.reconciled",
  "assignment.completed",
  "assignment.role.binding.changed",
  "assignment.amended",
  "assignment.reopened",
  "public_readme.improvement.applied",
  "document.stale.detected",
  "document.migration.applied",
  "project.identity.migrated",
  "unmanaged_change.detected",
  "sync.acknowledged",
  "organization.team.bound",
  "organization.team.kind.changed",
  "organization.agent.identity.changed",
  "organization.agent.membership.changed",
  "organization.external_agent.deployment.bound",
  "organization.external_agent.deployment.retired",
  "organization.channel.membership.changed",
  "organization.deliberation.participant.bound",
  "organization.deliberation.participant.released",
  "agent.context.promoted",
  "agent.context.handoff.recorded",
] as const;

export const eventTypesV2 = [
  ...eventTypesV1,
  "conversation.repository_work.completed",
  "agent.liveness.observed",
  "provider.process.observed",
  "work.causality.recorded",
  "resource.usage.recorded",
  "execution.stages.observed",
  "role.profile.activated",
] as const;

export const supervisionEventTypes = [
  "work.supervision.mandate.installed",
  "work.supervision.mandate.revoked",
  "work.supervision.bound",
  "work.responsibility.bound",
  "work.supervision.decision.recorded",
  "work.supervision.decision.superseded",
  "work.supervision.owner_reasoning.interruption_reconciled",
  "work.supervision.effect.observed",
  "work.supervision.readiness.failed",
  "work.supervision.preflight.blocked",
  "work.supervision.preflight.resolved",
  "work.supervision.review.recorded",
  "work.supervision.workspace.prepared",
  "work.supervision.delivery.queued",
  "work.supervision.delivery.observed",
  "work.supervision.escalation.recorded",
  "work.supervision.handoff.offered",
  "work.supervision.handoff.accepted",
  "work.supervision.peer.observed",
] as const;

export const eventTypesV3 = [
  ...eventTypesV2,
  "conversation.repository_knowledge.resolved",
  "repository.change.completed",
  "repository.knowledge.resolved",
  ...supervisionEventTypes,
  "managed.execution.reserved",
  "role.input.bound",
] as const;
export const eventTypesV4 = [
  ...eventTypesV3,
  "repository.knowledge.baseline.requested",
  "repository.knowledge.stage.recorded",
  "repository.knowledge.convergence.recorded",
  "assignment.convergence.archived",
  "repository.replica.diverged",
  "repository.replica.reconciled",
  ...documentFreshnessEventTypes,
  ...instructionCaptureEventTypes,
  "knowledge.convergence.owner.changed",
  "knowledge.convergence.delegation.continued",
  "provider.cli.admitted",
  "provider.cli.rejected",
  "knowledge.convergence.definitions.installed",
  "knowledge.publication.repaired",
  "knowledge.integration_target.absorbed",
] as const;
export const eventTypesV5 = [...eventTypesV4, ...knowledgeMaintenanceEventTypes] as const;
export const eventTypesV6 = [
  ...eventTypesV5,
  "context.quality.prepared",
  "context.quality.verified",
] as const;
export const eventTypesV7 = [
  ...eventTypesV6,
  "terminal.skill.observed",
  "terminal.skill.turn_assessed",
] as const;
export const eventTypesV8 = [
  ...eventTypesV7,
  "learning.observation.recorded",
  "knowledge.skill_candidate.proposed",
  "knowledge.skill_candidate.resolved",
  "knowledge.skill.usage_assessed",
  "knowledge.skill.retired",
] as const;
/** ADR-0563: the plan ledger. */
export const eventTypesV9 = [...eventTypesV8, ...planLedgerEventTypes] as const;
/** ADR-0613: the ADE's hosted sessions. */
export const eventTypesV10 = [...eventTypesV9, ...hostedSessionEventTypes] as const;
/**
 * ADR-0632: no new type. `resource.usage.recorded` may carry a hosted session's usage, which
 * `resourceUsageBeforeV11` keeps out of the envelope versions older readers accept.
 */
export const eventTypesV11 = eventTypesV10;
/**
 * No new type. `terminal.turn.observed` may say how a turn ended without a Stop hook, which
 * `terminalTurnObservedBeforeV12` keeps out of older envelope versions.
 */
export const eventTypesV12 = eventTypesV11;
/**
 * No new type. `execution.stages.observed` may say how a terminal hook's answer was delivered,
 * which `executionStagesObservedBeforeV13` keeps out of older envelope versions.
 */
export const eventTypesV13 = eventTypesV12;
/** ADR-0645: the launcher answered an unserved prompt from the checkout's cached base. */
export const eventTypesV14 = [...eventTypesV13, ...terminalBaseDeliveryEventTypes] as const;
/**
 * ADR-0641: agents mentioning each other in an ADE conversation. `terminal.context.prepared` may
 * also count the owner rules Lervo prepared, which `terminalContextPreparedBeforeV15` keeps out of
 * older envelope versions.
 */
export const eventTypesV15 = [...eventTypesV14, ...roomEventTypes] as const;
/**
 * Lervo ADE coordination: a conversation's lease widens by claims, and a refused claim is
 * recorded. `agent.context.promoted` may also record a `conversation_note`, which
 * `agentContextPromotedBeforeV16` keeps out of older envelope versions.
 */
export const eventTypesV16 = [...eventTypesV15, ...coordinationEventTypes] as const;
/**
 * ADR-0669: a turn answered from the cached base. `terminal.turn.observed` may also say that a
 * settled turn's repository change was not observed, or that the turn expired, which
 * `terminalTurnObservedBeforeV17` keeps out of older envelope versions.
 */
export const eventTypesV17 = [...eventTypesV16, ...terminalUnobservedTurnEventTypes] as const;
/** Lervo ADE coordination: a conversation's lease narrows at its turn's end. */
export const eventTypesV18 = [...eventTypesV17, ...leaseNarrowingEventTypes] as const;
/** ADR-0687: the Lervo knowledge store, its versions, and their delivery to agents. */
export const eventTypesV19 = [...eventTypesV18, ...knowledgeStoreEventTypes] as const;
/**
 * ADR-0687: schema 19 stays frozen as shipped in 0.76.0. Knowledge store changes after it are
 * written at schema 20, which adds no event type, so a reader that announces 20 is one that admits
 * them and a 0.76.0 reader blocks the writer from activating it.
 */
export const eventTypesV20 = [...eventTypesV19] as const;
/**
 * ADR-0693: agent memory. Schema 21 adds the `agent_memory` item kind, the memory fields of
 * delivery, observation, and acknowledgement, and `knowledge.memory.effect_recorded`, and it reads
 * any item kind that matches a pattern, so a later kind folds without a new schema
 * (`knowledgeStoreBeforeV21`). It also adds the six event types of ADR-0696, which ride on 21
 * because they ship in the same release as its readers, and the exchange budget's held and
 * released records, which ship in that release too.
 */
export const eventTypesV21 = [
  ...eventTypesV20,
  ...agentMemoryEventTypes,
  ...agentCommitmentEventTypes,
  ...roomExchangeHoldEventTypes,
] as const;
/** ADR-0700: work records. Nothing below 22 may carry them. */
export const eventTypesV22 = [...eventTypesV21, ...workRecordEventTypes] as const;
/**
 * pli_c15a8772: the owner rules a turn's writes were checked against. Readers ship first; a writer
 * records it only once its repository selects 23.
 */
export const eventTypesV23 = [...eventTypesV22, ...knowledgeTurnEventTypes] as const;
/** ADR-0726: a delivery's memory measures (`knowledgeStoreBeforeV24`); no new event type. */
export const eventTypesV24 = eventTypesV23;
/**
 * pli_3c352860: stage catalog 3 times each `Stop` operation under its own stage
 * (`executionStagesObservedBeforeV25`); no new event type.
 */
export const eventTypesV25 = eventTypesV24;
/**
 * pli_bbce7687: `provider.cli.rejected` may give `identity_check_unfinished`
 * (`providerCliRejectedBeforeV26`); no new event type.
 */
export const eventTypesV26 = eventTypesV25;
/**
 * ADR-0852: `terminal.context.prepared` may name the convergence stop line its context carried
 * (`terminalContextPreparedBeforeV27`); no new event type.
 */
export const eventTypesV27 = eventTypesV26;
/**
 * ADR-0852: every knowledge query run, and the selected sources a turn read
 * (`terminalTurnObservedBeforeV28`). Nothing below 28 may carry them.
 */
export const eventTypesV28 = [...eventTypesV27, ...knowledgeQueryEventTypes] as const;
/**
 * ADR-0855: a `failed_open` action check's cause, token, and late outcome
 * (`knowledgeStoreBeforeV29`); no new event type.
 */
export const eventTypesV29 = eventTypesV28;
/**
 * ADR-0882: a `plan.work.changed` record may name its `origin`, the owner's message its work comes
 * from; no new event type. Work records stay schema 22 events and a writer below 30 drops the
 * origin, so the version gates the writers, not the envelopes.
 */
export const eventTypesV30 = eventTypesV29;
/**
 * ADR-0853 `knowledge.delivery.recorded` names the form of every rule its answer carried, the
 * kinds of calls it answered, and when the session's context was last emptied
 * (`knowledgeStoreBeforeV31`); no new event type.
 */
export const eventTypesV31 = eventTypesV30;
/**
 * `terminal.turn.observed` names the knowledge store session its turn ran in and where that store
 * stood at its prompt (`terminalTurnObservedBeforeV32`); no new event type.
 */
export const eventTypesV32 = eventTypesV31;
/**
 * ADR-1012 `execution.stages.observed` names the error under a hook's failure
 * (`executionStagesObservedBeforeV33`); no new event type.
 */
export const eventTypesV33 = eventTypesV32;
/**
 * ADR-1021 `knowledge.delivery.recorded` names which context of its session the answer went to
 * (`knowledgeStoreBeforeV34`); no new event type.
 */
export const eventTypesV34 = eventTypesV33;
/**
 * ADR-1181 `knowledge.proposal.recorded` says how a proposal ended that no commit applied and no
 * session declined (`knowledgeStoreBeforeV35`); no new event type.
 */
export const eventTypesV35 = eventTypesV34;
export const eventTypes = eventTypesV35;

const eventEnvelopeProperties = {
  eventId: eventIdSchema,
  projectId: projectIdSchema,
  runId: runIdSchema,
  sessionId: sessionIdSchema,
  seq: { type: "integer", minimum: 1 },
  occurredAt: timestampSchema,
  actor: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["user", "agent", "system", "provider"] },
      provider: providerSchema,
    },
    required: ["kind"],
    additionalProperties: false,
  },
  policyVersion: sha256Schema,
  payload: { type: "object" },
  previousHash: { anyOf: [sha256Schema, { type: "null" }] },
  eventHash: sha256Schema,
} as const;

const eventEnvelopeRequired = [
  "eventId",
  "projectId",
  "runId",
  "sessionId",
  "seq",
  "type",
  "occurredAt",
  "actor",
  "schemaVersion",
  "policyVersion",
  "payload",
  "previousHash",
  "eventHash",
] as const;

const eventEnvelopeInvariants = [
  {
    if: { properties: { seq: { const: 1 } }, required: ["seq"] },
    then: { properties: { previousHash: { type: "null" } } },
    else: { properties: { previousHash: sha256Schema } },
  },
  {
    if: {
      properties: {
        actor: {
          type: "object",
          properties: { kind: { enum: ["agent", "provider"] } },
          required: ["kind"],
        },
      },
    },
    then: {
      properties: {
        actor: {
          type: "object",
          properties: { kind: { type: "string" }, provider: providerSchema },
          required: ["kind", "provider"],
        },
      },
    },
  },
  resourceUsageBeforeV11,
  terminalTurnObservedBeforeV12,
  executionStagesObservedBeforeV13,
  executionStagesObservedBeforeV25,
  executionStagesObservedBeforeV33,
  providerCliRejectedBeforeV26,
  terminalContextPreparedBeforeV15,
  terminalContextPreparedBeforeV27,
  terminalTurnObservedBeforeV28,
  terminalTurnObservedBeforeV32,
  agentContextPromotedBeforeV16,
  terminalTurnObservedBeforeV17,
  knowledgeStoreBeforeV20,
  knowledgeStoreFromV20,
  knowledgeStoreBeforeV21,
  knowledgeStoreBeforeV23,
  knowledgeStoreBeforeV24,
  knowledgeStoreBeforeV29,
  knowledgeStoreBeforeV31,
  knowledgeStoreBeforeV34,
  knowledgeStoreBeforeV35,
  roomMentionFailedBeforeV21,
] as const;

export const eventEnvelopeV1Schema = {
  type: "object",
  properties: {
    ...eventEnvelopeProperties,
    type: { type: "string", enum: eventTypesV1 },
    schemaVersion: { type: "integer", const: 1 },
  },
  required: eventEnvelopeRequired,
  allOf: eventEnvelopeInvariants,
  additionalProperties: false,
} as const;

export const eventEnvelopeV2Schema = {
  type: "object",
  properties: {
    ...eventEnvelopeProperties,
    type: { type: "string", enum: eventTypesV2 },
    schemaVersion: { type: "integer", const: 2 },
  },
  required: eventEnvelopeRequired,
  allOf: eventEnvelopeInvariants,
  additionalProperties: false,
} as const;

export const eventEnvelopeSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.lervo.dev/v0/event.schema.json",
  title: "Lervo readable append-only event envelope",
  type: "object",
  properties: {
    ...eventEnvelopeProperties,
    type: { type: "string" },
    schemaVersion: { type: "integer" },
  },
  required: eventEnvelopeRequired,
  allOf: eventEnvelopeInvariants,
  additionalProperties: false,
  oneOf: [
    {
      properties: {
        type: { enum: eventTypesV1 },
        schemaVersion: { const: 1 },
      },
    },
    {
      properties: {
        type: { enum: eventTypesV2 },
        schemaVersion: { const: 2 },
      },
    },
    {
      properties: {
        type: { enum: eventTypesV3 },
        schemaVersion: { const: 3 },
      },
    },
    {
      properties: {
        type: { enum: eventTypesV4 },
        schemaVersion: { const: 4 },
      },
    },
    {
      properties: {
        type: { enum: eventTypesV5 },
        schemaVersion: { const: 5 },
      },
    },
    {
      properties: {
        type: { enum: eventTypesV6 },
        schemaVersion: { const: 6 },
      },
    },
    { properties: { type: { enum: eventTypesV7 }, schemaVersion: { const: 7 } } },
    { properties: { type: { enum: eventTypesV8 }, schemaVersion: { const: 8 } } },
    { properties: { type: { enum: eventTypesV9 }, schemaVersion: { const: 9 } } },
    { properties: { type: { enum: eventTypesV10 }, schemaVersion: { const: 10 } } },
    { properties: { type: { enum: eventTypesV11 }, schemaVersion: { const: 11 } } },
    { properties: { type: { enum: eventTypesV12 }, schemaVersion: { const: 12 } } },
    { properties: { type: { enum: eventTypesV13 }, schemaVersion: { const: 13 } } },
    { properties: { type: { enum: eventTypesV14 }, schemaVersion: { const: 14 } } },
    { properties: { type: { enum: eventTypesV15 }, schemaVersion: { const: 15 } } },
    { properties: { type: { enum: eventTypesV16 }, schemaVersion: { const: 16 } } },
    { properties: { type: { enum: eventTypesV17 }, schemaVersion: { const: 17 } } },
    { properties: { type: { enum: eventTypesV18 }, schemaVersion: { const: 18 } } },
    { properties: { type: { enum: eventTypesV19 }, schemaVersion: { const: 19 } } },
    { properties: { type: { enum: eventTypesV20 }, schemaVersion: { const: 20 } } },
    { properties: { type: { enum: eventTypesV21 }, schemaVersion: { const: 21 } } },
    { properties: { type: { enum: eventTypesV22 }, schemaVersion: { const: 22 } } },
    { properties: { type: { enum: eventTypesV23 }, schemaVersion: { const: 23 } } },
    { properties: { type: { enum: eventTypesV24 }, schemaVersion: { const: 24 } } },
    { properties: { type: { enum: eventTypesV25 }, schemaVersion: { const: 25 } } },
    { properties: { type: { enum: eventTypesV26 }, schemaVersion: { const: 26 } } },
    { properties: { type: { enum: eventTypesV27 }, schemaVersion: { const: 27 } } },
    { properties: { type: { enum: eventTypesV28 }, schemaVersion: { const: 28 } } },
    { properties: { type: { enum: eventTypesV29 }, schemaVersion: { const: 29 } } },
    { properties: { type: { enum: eventTypesV30 }, schemaVersion: { const: 30 } } },
    { properties: { type: { enum: eventTypesV31 }, schemaVersion: { const: 31 } } },
    { properties: { type: { enum: eventTypesV32 }, schemaVersion: { const: 32 } } },
    { properties: { type: { enum: eventTypesV33 }, schemaVersion: { const: 33 } } },
    { properties: { type: { enum: eventTypesV34 }, schemaVersion: { const: 34 } } },
    { properties: { type: { enum: eventTypesV35 }, schemaVersion: { const: 35 } } },
  ],
} as const;

export type EventEnvelopeV1 = FromSchema<typeof eventEnvelopeV1Schema>;
export type EventEnvelopeV2 = FromSchema<typeof eventEnvelopeV2Schema>;
export type EventEnvelopeV3 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 3;
  type: (typeof eventTypesV3)[number];
};
export type EventEnvelopeV4 = Omit<EventEnvelopeV3, "schemaVersion" | "type"> & {
  schemaVersion: 4;
  type: (typeof eventTypesV4)[number];
};
export type EventEnvelopeV5 = Omit<EventEnvelopeV4, "schemaVersion" | "type"> & {
  schemaVersion: 5;
  type: (typeof eventTypesV5)[number];
};
export type EventEnvelopeV6 = Omit<EventEnvelopeV5, "schemaVersion" | "type"> & {
  schemaVersion: 6;
  type: (typeof eventTypesV6)[number];
};
export type EventEnvelopeV7 = Omit<EventEnvelopeV6, "schemaVersion" | "type"> & {
  schemaVersion: 7;
  type: (typeof eventTypesV7)[number];
};
export type EventEnvelopeV8 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 8;
  type: (typeof eventTypesV8)[number];
};
export type EventEnvelopeV9 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 9;
  type: (typeof eventTypesV9)[number];
};
export type EventEnvelopeV10 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 10;
  type: (typeof eventTypesV10)[number];
};
export type EventEnvelopeV11 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 11;
  type: (typeof eventTypesV11)[number];
};
export type EventEnvelopeV12 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 12;
  type: (typeof eventTypesV12)[number];
};
export type EventEnvelopeV13 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 13;
  type: (typeof eventTypesV13)[number];
};
export type EventEnvelopeV14 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 14;
  type: (typeof eventTypesV14)[number];
};
export type EventEnvelopeV15 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 15;
  type: (typeof eventTypesV15)[number];
};
export type EventEnvelopeV16 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 16;
  type: (typeof eventTypesV16)[number];
};
export type EventEnvelopeV17 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 17;
  type: (typeof eventTypesV17)[number];
};
export type EventEnvelopeV18 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 18;
  type: (typeof eventTypesV18)[number];
};
export type EventEnvelopeV19 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 19;
  type: (typeof eventTypesV19)[number];
};
export type EventEnvelopeV20 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 20;
  type: (typeof eventTypesV20)[number];
};
export type EventEnvelopeV21 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 21;
  type: (typeof eventTypesV21)[number];
};
export type EventEnvelopeV22 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 22;
  type: (typeof eventTypesV22)[number];
};
export type EventEnvelopeV23 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 23;
  type: (typeof eventTypesV23)[number];
};
export type EventEnvelopeV24 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 24;
  type: (typeof eventTypesV24)[number];
};
export type EventEnvelopeV25 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 25;
  type: (typeof eventTypesV25)[number];
};
export type EventEnvelopeV26 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 26;
  type: (typeof eventTypesV26)[number];
};
export type EventEnvelopeV27 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 27;
  type: (typeof eventTypesV27)[number];
};
export type EventEnvelopeV28 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 28;
  type: (typeof eventTypesV28)[number];
};
export type EventEnvelopeV29 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 29;
  type: (typeof eventTypesV29)[number];
};
export type EventEnvelopeV30 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 30;
  type: (typeof eventTypesV30)[number];
};
export type EventEnvelopeV31 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 31;
  type: (typeof eventTypesV31)[number];
};
export type EventEnvelopeV32 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 32;
  type: (typeof eventTypesV32)[number];
};
export type EventEnvelopeV33 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 33;
  type: (typeof eventTypesV33)[number];
};
export type EventEnvelopeV34 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 34;
  type: (typeof eventTypesV34)[number];
};
export type EventEnvelopeV35 = Omit<EventEnvelopeV2, "schemaVersion" | "type"> & {
  schemaVersion: 35;
  type: (typeof eventTypesV35)[number];
};
export type EventEnvelope = Omit<EventEnvelopeV35, "schemaVersion"> & {
  schemaVersion:
    | EventEnvelopeV1["schemaVersion"]
    | EventEnvelopeV2["schemaVersion"]
    | 3
    | 4
    | 5
    | 6
    | 7
    | 8
    | 9
    | 10
    | 11
    | 12
    | 13
    | 14
    | 15
    | 16
    | 17
    | 18
    | 19
    | 20
    | 21
    | 22
    | 23
    | 24
    | 25
    | 26
    | 27
    | 28
    | 29
    | 30
    | 31
    | 32
    | 33
    | 34
    | 35;
};
/**
 * `T` with its `events` typed as non-empty `EventEnvelope`s, keeping every other property and any
 * index signature. Reports use it because the envelope schema, with one branch per event schema
 * version, is too deep for `FromSchema`.
 */
export type WithEnvelopeEvents<T> = {
  [K in keyof T]: K extends "events" ? [EventEnvelope, ...EventEnvelope[]] : T[K];
};
export type EventTypeV1 = (typeof eventTypesV1)[number];
export type EventTypeV2 = (typeof eventTypesV2)[number];
export type EventType = (typeof eventTypesV33)[number];
