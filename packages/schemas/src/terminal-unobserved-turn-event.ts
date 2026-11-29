import type { FromSchema } from "json-schema-to-ts";

import { sha256Schema, timestampSchema } from "./common.js";
import { terminalBaseDeliveryReasons } from "./terminal-base-delivery-event.js";

/**
 * Schema 17 (ADR-0669): turn evidence for what a hook did not observe. A turn the launcher
 * answered from the cached base gets `terminal.turn.cached_base_observed`, and
 * `terminal.turn.observed` may say that a settled turn's repository change was not observed.
 */
export const terminalUnobservedTurnEventTypes = ["terminal.turn.cached_base_observed"] as const;

/**
 * Why a settled turn's repository change is unobserved: it ended at a cached-base prompt, which
 * took no snapshot, or its session never returned and the turn expired.
 */
export const terminalTurnUnobservedReasons = ["cached_base_boundary", "no_end_snapshot"] as const;

/** The fields a turn record with an observed repository change carries, and an unobserved one never does. */
const observedRepositoryFields = [
  "repositoryRevisionBefore",
  "repositoryRevisionAfter",
  "repositoryChanged",
  "finalWorkstreamId",
  "finalWorkstreamRevision",
  "finalWorkstreamSnapshotHash",
] as const;

/**
 * The schema-17 rules of `terminal.turn.observed`: an unobserved change has its reason, a
 * not-inspected lifecycle, an ending other than a Stop hook, and none of the observed fields; a
 * not-inspected lifecycle appears only with it.
 */
export const terminalTurnObservedUnobservedRules = [
  {
    if: { properties: { repositoryObservation: {} }, required: ["repositoryObservation"] },
    then: {
      required: ["repositoryUnobservedReason", "ending"],
      properties: {
        repositoryUnobservedReason: {},
        lifecycleStatus: { const: "not_inspected" },
        ending: { not: { const: "stop_hook" } },
      },
      propertyNames: { not: { enum: observedRepositoryFields } },
    },
    else: {
      properties: { lifecycleStatus: { enum: ["current", "action_required"] } },
      propertyNames: { not: { const: "repositoryUnobservedReason" } },
    },
  },
] as const;

/**
 * An envelope invariant: below schema 17, `terminal.turn.observed` has no unobserved change, no
 * `not_inspected` lifecycle, and no `expired` ending. The payload schema ignores the envelope
 * version.
 */
export const terminalTurnObservedBeforeV17 = {
  if: {
    properties: {
      type: { const: "terminal.turn.observed" },
      schemaVersion: { type: "integer", maximum: 16 },
    },
    required: ["type", "schemaVersion"],
  },
  then: {
    properties: {
      payload: {
        type: "object",
        properties: {
          lifecycleStatus: { enum: ["current", "action_required"] },
          ending: { not: { const: "expired" } },
        },
        propertyNames: {
          not: { enum: ["repositoryObservation", "repositoryUnobservedReason"] },
        },
      },
    },
  },
} as const;

/**
 * A turn the launcher answered from the cached base, recorded by its Stop. It claims only that
 * the cached base was delivered: no selection, loading, injection, or use, and no repository
 * change, because the turn prepared no snapshot. It holds digests, closed codes, and times only.
 */
export const terminalTurnCachedBaseObservedEventPayloadSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.lervo.dev/v0/terminal-turn-cached-base-observed-event-payload.schema.json",
  type: "object",
  properties: {
    observationId: { type: "string", pattern: "^tobs_[a-f0-9]{32}$" },
    providerSessionDigest: sha256Schema,
    contextStatus: { const: "cached_base_delivered" },
    baseDeliveryReason: { type: "string", enum: terminalBaseDeliveryReasons },
    /** The SHA-256 of the exact bytes the launcher printed. */
    baseContentDigest: sha256Schema,
    basePreparedAt: timestampSchema,
    baseDeliveredAt: timestampSchema,
    providerInjectionStatus: { const: "unobserved" },
    providerUseStatus: { const: "unknown" },
    ending: { const: "stop_hook" },
    repositoryObservation: { const: "unobserved" },
    repositoryUnobservedReason: { const: "no_prepared_snapshot" },
  },
  required: [
    "observationId",
    "providerSessionDigest",
    "contextStatus",
    "baseDeliveryReason",
    "baseContentDigest",
    "basePreparedAt",
    "baseDeliveredAt",
    "providerInjectionStatus",
    "providerUseStatus",
    "ending",
    "repositoryObservation",
    "repositoryUnobservedReason",
  ],
  additionalProperties: false,
} as const;

export type TerminalTurnCachedBaseObservedEventPayload = FromSchema<
  typeof terminalTurnCachedBaseObservedEventPayloadSchema
>;
