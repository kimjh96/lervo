import type { FromSchema } from "json-schema-to-ts";

import {
  MAX_CONTEXT_SOURCE_BYTES,
  documentIdSchema,
  eventIdSchema,
  repositoryRelativePathSchema,
  sha256Schema,
  timestampSchema,
} from "./common.js";
import {
  terminalTurnObservedUnobservedRules,
  terminalTurnUnobservedReasons,
} from "./terminal-unobserved-turn-event.js";

const observationIdSchema = {
  type: "string",
  pattern: "^tobs_[A-Za-z0-9][A-Za-z0-9_-]{7,63}$",
} as const;

const optionalTurnDigestSchema = { ...sha256Schema, type: ["string", "null"] } as const;
const optionalWorkspaceIdSchema = {
  type: ["string", "null"],
  pattern: "^wsp_[a-f0-9]{24}$",
} as const;
const optionalAssignmentIdSchema = {
  type: ["string", "null"],
  pattern: "^asn_[a-f0-9]{24}$",
} as const;
const optionalWriterSessionIdSchema = {
  type: ["string", "null"],
  pattern: "^ses_[A-Za-z0-9_-]{8,128}$",
} as const;
const optionalPositiveIntegerSchema = {
  type: ["integer", "null"],
  minimum: 1,
} as const;
const optionalExecutionKindSchema = {
  anyOf: [{ type: "string", enum: ["worker", "integrator"] }, { type: "null" }],
} as const;

const preparedDocumentSchema = {
  type: "object",
  properties: {
    conceptId: { type: "string", pattern: "^concept_[a-f0-9]{24}$" },
    path: repositoryRelativePathSchema,
    contentHash: sha256Schema,
    scope: { type: "string", enum: ["full", "prefix"] },
    deliveredByteCount: { type: "integer", minimum: 1, maximum: MAX_CONTEXT_SOURCE_BYTES },
    assurance: { type: "string", enum: ["unreviewed", "human_reviewed"] },
    freshness: { type: "string", enum: ["current", "stale", "unknown"] },
  },
  required: [
    "conceptId",
    "path",
    "contentHash",
    "scope",
    "deliveredByteCount",
    "assurance",
    "freshness",
  ],
  additionalProperties: false,
} as const;

const queryProjectionReceiptSchema = {
  type: "object",
  properties: {
    schemaVersion: { const: 1 },
    receiptId: { type: "string", pattern: "^sqproj_[a-f0-9]{24}$" },
    stageId: { const: "query_projection" },
    projector: {
      type: "object",
      properties: {
        id: { type: "string", pattern: "^[a-z][a-z0-9]*(?:[._-][a-z0-9]+){0,7}$" },
        version: { type: "integer", minimum: 1, maximum: 1000000 },
        buildId: { type: "string", pattern: "^sqbuild_[a-f0-9]{24}$" },
      },
      required: ["id", "version", "buildId"],
      additionalProperties: false,
    },
    requestDigest: sha256Schema,
    contextDigest: sha256Schema,
    projectorResultDigest: sha256Schema,
    requestedLanguage: { type: "string", pattern: "^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,3}$" },
    limits: {
      type: "object",
      properties: {
        maximumQueries: { type: "integer", minimum: 1, maximum: 8 },
        maximumQueryCharacters: { type: "integer", minimum: 1, maximum: 500 },
      },
      required: ["maximumQueries", "maximumQueryCharacters"],
      additionalProperties: false,
    },
    projectedQueryCount: { type: "integer", minimum: 0, maximum: 8 },
    projectedQueryDigest: sha256Schema,
    durationMs: { type: "integer", minimum: 0, maximum: 600000 },
    status: { type: "string", enum: ["completed", "empty", "failed"] },
    usage: {
      type: "object",
      properties: {
        inputTokens: { type: "integer", minimum: 0 },
        cachedInputTokens: { type: "integer", minimum: 0 },
        outputTokens: { type: "integer", minimum: 0 },
        reasoningOutputTokens: { type: "integer", minimum: 0 },
        totalTokens: { type: "integer", minimum: 0 },
        contextWindow: {
          anyOf: [{ type: "integer", minimum: 1 }, { type: "null" }],
        },
      },
      required: [
        "inputTokens",
        "cachedInputTokens",
        "outputTokens",
        "reasoningOutputTokens",
        "totalTokens",
        "contextWindow",
      ],
      additionalProperties: false,
    },
    privacy: {
      type: "object",
      properties: {
        requestText: { const: "excluded" },
        contextText: { const: "excluded" },
        projectedQueryText: { const: "excluded" },
      },
      required: ["requestText", "contextText", "projectedQueryText"],
      additionalProperties: false,
    },
  },
  required: [
    "schemaVersion",
    "receiptId",
    "stageId",
    "projector",
    "requestDigest",
    "contextDigest",
    "projectorResultDigest",
    "requestedLanguage",
    "limits",
    "projectedQueryCount",
    "projectedQueryDigest",
    "durationMs",
    "status",
    "privacy",
  ],
  additionalProperties: false,
} as const;

/**
 * Schema 15: the counts of the turn's instruction preparation report. They say how many owner
 * rules Lervo prepared, never that the provider applied them. `omittedCount` is null exactly when
 * the catalog could not be read, as in the report.
 */
/**
 * Schema 27 (ADR-0852): the convergence stop line this turn's prepared context carried, by the
 * stop's start when the projection knew it and its reason code. Absent means no such line.
 */
const convergenceStopShownSchema = {
  type: "object",
  properties: {
    since: { anyOf: [timestampSchema, { type: "null" }] },
    reason: { type: ["string", "null"], minLength: 1, maxLength: 256 },
  },
  required: ["since", "reason"],
  additionalProperties: false,
} as const;

const appliedInstructionsSchema = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["complete", "incomplete", "unavailable"] },
    preparedCount: { type: "integer", minimum: 0, maximum: 256 },
    omittedCount: { type: ["integer", "null"], minimum: 0, maximum: 4096 },
  },
  required: ["status", "preparedCount", "omittedCount"],
  additionalProperties: false,
  if: { properties: { status: { const: "unavailable" } } },
  then: { properties: { preparedCount: { const: 0 }, omittedCount: { type: "null" } } },
  else: {
    properties: { omittedCount: { type: "integer" } },
    if: { properties: { status: { const: "complete" } } },
    then: { properties: { omittedCount: { const: 0 } } },
  },
} as const;

export const terminalContextPreparedEventPayloadSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.lervo.dev/v0/terminal-context-prepared-event-payload.schema.json",
  type: "object",
  properties: {
    observationId: observationIdSchema,
    executionMode: { const: "unmanaged" },
    providerSessionDigest: sha256Schema,
    providerTurnDigest: optionalTurnDigestSchema,
    sourceSnapshotId: { type: "string", pattern: "^ksnap_[a-f0-9]{24}$" },
    repositoryRevision: sha256Schema,
    requestDigest: sha256Schema,
    queryDigest: sha256Schema,
    queryProjectionReceipt: queryProjectionReceiptSchema,
    groundingStatus: {
      type: "string",
      enum: ["ready", "clarify", "abstain", "approval_required"],
    },
    groundingWorkflowId: {
      anyOf: [
        { type: "string", pattern: "^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$" },
        { type: "null" },
      ],
    },
    groundingSourceClasses: {
      type: "array",
      maxItems: 7,
      uniqueItems: true,
      items: {
        type: "string",
        enum: [
          "user_context",
          "repository_instructions",
          "current_workstream",
          "durable_decision",
          "repository_state",
          "knowledge_projection",
          "execution_evidence",
        ],
      },
    },
    groundingSubjectIds: {
      type: "array",
      maxItems: 16,
      uniqueItems: true,
      items: { type: "string", pattern: "^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$" },
    },
    groundingProviderIds: {
      type: "array",
      maxItems: 8,
      uniqueItems: true,
      items: { type: "string", pattern: "^[a-z][a-z0-9._-]{0,63}$" },
    },
    groundingReasons: {
      type: "array",
      maxItems: 16,
      uniqueItems: true,
      items: { type: "string", pattern: "^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$" },
    },
    durableInstructionStatus: {
      type: "string",
      enum: ["ignored", "workstream", "current", "pending", "applied", "blocked"],
    },
    durableInstructionRuleId: {
      anyOf: [{ type: "string", pattern: "^rule_[a-f0-9]{24}$" }, { type: "null" }],
    },
    durableInstructionTargetPath: {
      anyOf: [repositoryRelativePathSchema, { type: "null" }],
    },
    durableInstructionReasonIds: {
      type: "array",
      maxItems: 16,
      uniqueItems: true,
      items: { type: "string", pattern: "^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$" },
    },
    selectionStatus: { type: "string", enum: ["selected", "not_selected"] },
    loadingStatus: { type: "string", enum: ["observed", "not_run"] },
    hookPreparationStatus: { const: "observed" },
    providerInjectionStatus: { const: "unobserved" },
    providerUseStatus: { const: "unknown" },
    contextHash: sha256Schema,
    recommendationCount: { type: "integer", minimum: 0, maximum: 100 },
    loadedDocuments: { type: "array", items: preparedDocumentSchema, maxItems: 6 },
    selectedPointers: {
      type: "array",
      maxItems: 3,
      items: {
        type: "object",
        properties: {
          path: repositoryRelativePathSchema,
          contentHash: sha256Schema,
          kind: { type: "string", enum: ["skill", "decision", "instruction"] },
        },
        required: ["path", "contentHash", "kind"],
        additionalProperties: false,
      },
    },
    workstreamId: { anyOf: [{ type: "string", pattern: "^wks_[a-f0-9]{24}$" }, { type: "null" }] },
    workstreamRevision: { anyOf: [{ type: "integer", minimum: 1 }, { type: "null" }] },
    workstreamSnapshotHash: { anyOf: [sha256Schema, { type: "null" }] },
    workstreamScope: { anyOf: [{ type: "string", enum: ["full", "prefix"] }, { type: "null" }] },
    workstreamDeliveredByteCount: {
      anyOf: [{ type: "integer", minimum: 1, maximum: 8192 }, { type: "null" }],
    },
    workspaceExecutionKind: optionalExecutionKindSchema,
    workspaceId: optionalWorkspaceIdSchema,
    workspaceGeneration: optionalPositiveIntegerSchema,
    workspaceRevision: optionalPositiveIntegerSchema,
    assignmentId: optionalAssignmentIdSchema,
    leaseGeneration: optionalPositiveIntegerSchema,
    writerSessionId: optionalWriterSessionIdSchema,
    appliedInstructions: appliedInstructionsSchema,
    convergenceStopShown: convergenceStopShownSchema,
  },
  required: [
    "observationId",
    "executionMode",
    "providerSessionDigest",
    "providerTurnDigest",
    "sourceSnapshotId",
    "queryDigest",
    "contextHash",
    "recommendationCount",
    "loadedDocuments",
  ],
  dependentRequired: {
    requestDigest: [
      "groundingStatus",
      "groundingWorkflowId",
      "groundingSourceClasses",
      "groundingSubjectIds",
      "groundingProviderIds",
      "groundingReasons",
      "selectionStatus",
      "loadingStatus",
      "hookPreparationStatus",
      "providerInjectionStatus",
      "providerUseStatus",
    ],
    queryProjectionReceipt: [
      "requestDigest",
      "groundingStatus",
      "groundingWorkflowId",
      "groundingSourceClasses",
      "groundingSubjectIds",
      "groundingProviderIds",
      "groundingReasons",
      "selectionStatus",
      "loadingStatus",
      "hookPreparationStatus",
      "providerInjectionStatus",
      "providerUseStatus",
    ],
    repositoryRevision: [
      "workstreamId",
      "workstreamRevision",
      "workstreamSnapshotHash",
      "workstreamScope",
      "workstreamDeliveredByteCount",
    ],
    workstreamId: [
      "workstreamRevision",
      "workstreamSnapshotHash",
      "workstreamScope",
      "workstreamDeliveredByteCount",
    ],
    workstreamRevision: [
      "workstreamId",
      "workstreamSnapshotHash",
      "workstreamScope",
      "workstreamDeliveredByteCount",
    ],
    workstreamSnapshotHash: [
      "workstreamId",
      "workstreamRevision",
      "workstreamScope",
      "workstreamDeliveredByteCount",
    ],
    workstreamScope: [
      "workstreamId",
      "workstreamRevision",
      "workstreamSnapshotHash",
      "workstreamDeliveredByteCount",
    ],
    workstreamDeliveredByteCount: [
      "workstreamId",
      "workstreamRevision",
      "workstreamSnapshotHash",
      "workstreamScope",
    ],
    durableInstructionStatus: [
      "durableInstructionRuleId",
      "durableInstructionTargetPath",
      "durableInstructionReasonIds",
    ],
    durableInstructionRuleId: [
      "durableInstructionStatus",
      "durableInstructionTargetPath",
      "durableInstructionReasonIds",
    ],
    durableInstructionTargetPath: [
      "durableInstructionStatus",
      "durableInstructionRuleId",
      "durableInstructionReasonIds",
    ],
    durableInstructionReasonIds: [
      "durableInstructionStatus",
      "durableInstructionRuleId",
      "durableInstructionTargetPath",
    ],
  },
  additionalProperties: false,
} as const;

export const terminalReferenceObservedEventPayloadSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.lervo.dev/v0/terminal-reference-observed-event-payload.schema.json",
  type: "object",
  properties: {
    observationId: observationIdSchema,
    contextEventId: eventIdSchema,
    conceptId: { type: "string", pattern: "^concept_[a-f0-9]{24}$" },
    documentId: documentIdSchema,
    path: repositoryRelativePathSchema,
    contentHash: sha256Schema,
    scope: { type: "string", enum: ["full", "prefix"] },
    referenceKind: { type: "string", enum: ["output_citation", "path_mention"] },
    providerSessionDigest: sha256Schema,
    providerTurnDigest: optionalTurnDigestSchema,
  },
  required: [
    "observationId",
    "contextEventId",
    "path",
    "contentHash",
    "scope",
    "referenceKind",
    "providerSessionDigest",
    "providerTurnDigest",
  ],
  if: { properties: { referenceKind: { const: "output_citation" } }, required: ["referenceKind"] },
  then: {
    properties: { conceptId: {} },
    required: ["conceptId"],
  },
  else: { properties: { documentId: {} }, required: ["documentId"] },
  additionalProperties: false,
} as const;

/**
 * How a turn ended (schema 12). Claude runs no Stop hook for an interrupted turn, so Lervo settles
 * it at the next prompt, at session end or the next session start, or from the provider's own
 * interrupt signal. Schema 17 adds `expired`: the session never returned within six hours.
 */
export const terminalTurnEndingsWithoutStop = [
  "next_prompt",
  "session_end",
  "session_start",
  "provider_interrupt",
  "expired",
] as const;
export const terminalTurnEndings = ["stop_hook", ...terminalTurnEndingsWithoutStop] as const;
export type TerminalTurnEnding = (typeof terminalTurnEndings)[number];

/** Why a turn's reads through the provider's own read tool could not be observed (ADR-0852). */
export const terminalTurnLoadedUnknownReasons = [
  /** The provider's adapter reads no turn entries from its transcript. */
  "no_turn_reading",
  /** Neither the turn nor its start in the transcript is proven. */
  "turn_start_unknown",
  /** The turn's stretch of the transcript could not be read. */
  "transcript_unreadable",
  /** The turn's stretch was longer than one read takes, so its earliest calls were not read. */
  "transcript_truncated",
] as const;
export type TerminalTurnLoadedUnknownReason = (typeof terminalTurnLoadedUnknownReasons)[number];

/**
 * Schema 28 (ADR-0852, section 5). The selected sources the turn read through the provider's own
 * read tool, origin `agent_read`, with how many distinct paths that tool read; or `unknown` with
 * why. A read through a shell command is never parsed, so it is not one of them.
 */
const terminalTurnLoadedSchema = {
  oneOf: [
    {
      type: "object",
      properties: {
        origin: { const: "agent_read" },
        status: { const: "observed" },
        documentIds: { type: "array", maxItems: 256, uniqueItems: true, items: documentIdSchema },
        readCount: { type: "integer", minimum: 0 },
      },
      required: ["origin", "status", "documentIds", "readCount"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        origin: { const: "agent_read" },
        status: { const: "unknown" },
        reason: { type: "string", enum: terminalTurnLoadedUnknownReasons },
      },
      required: ["origin", "status", "reason"],
      additionalProperties: false,
    },
  ],
} as const;

/**
 * Schema 32 (ADR-0898). Which knowledge store session the turn ran in and where that store stood
 * at the turn's prompt, so a reader finds the deliveries the turn received. `startSeq` is null
 * when this turn's own prompt recorded none, so its start in the store is unknown.
 */
const terminalTurnKnowledgeLinkSchema = {
  type: "object",
  properties: {
    sessionDigest: sha256Schema,
    startSeq: { anyOf: [{ type: "integer", minimum: 0 }, { type: "null" }] },
  },
  required: ["sessionDigest", "startSeq"],
  additionalProperties: false,
} as const;

export const terminalTurnObservedEventPayloadSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.lervo.dev/v0/terminal-turn-observed-event-payload.schema.json",
  type: "object",
  properties: {
    observationId: observationIdSchema,
    contextEventId: eventIdSchema,
    referenceEventIds: { type: "array", items: eventIdSchema, uniqueItems: true },
    referenceCount: { type: "integer", minimum: 0 },
    selectedCount: { type: "integer", minimum: 0 },
    pathMentionCount: { type: "integer", minimum: 0 },
    referenceTelemetry: { type: "string", enum: ["observed", "unavailable"] },
    /** Schema 17 adds `not_inspected`, only for a turn whose repository change is unobserved. */
    lifecycleStatus: { type: "string", enum: ["current", "action_required", "not_inspected"] },
    /**
     * The Stop gate's verdict, or `not_checked` for a turn that ended without a Stop hook
     * (schema 12), which the gate never saw.
     */
    completionResult: { type: "string", enum: ["allowed", "blocked", "not_checked"] },
    repositoryRevisionBefore: sha256Schema,
    repositoryRevisionAfter: sha256Schema,
    repositoryChanged: { type: "boolean" },
    finalWorkstreamId: {
      anyOf: [{ type: "string", pattern: "^wks_[a-f0-9]{24}$" }, { type: "null" }],
    },
    finalWorkstreamRevision: { anyOf: [{ type: "integer", minimum: 1 }, { type: "null" }] },
    finalWorkstreamSnapshotHash: { anyOf: [sha256Schema, { type: "null" }] },
    providerSessionDigest: sha256Schema,
    providerTurnDigest: optionalTurnDigestSchema,
    workspaceExecutionKind: optionalExecutionKindSchema,
    workspaceId: optionalWorkspaceIdSchema,
    workspaceGeneration: optionalPositiveIntegerSchema,
    workspaceRevision: optionalPositiveIntegerSchema,
    assignmentId: optionalAssignmentIdSchema,
    leaseGeneration: optionalPositiveIntegerSchema,
    writerSessionId: optionalWriterSessionIdSchema,
    workspaceCheckpointEventId: { anyOf: [eventIdSchema, { type: "null" }] },
    /** Schema 12. How the turn ended; absent means the Stop hook ran. */
    ending: { type: "string", enum: terminalTurnEndings },
    /**
     * Schema 17. The turn's repository change was not observed: a reader shows it as unobserved,
     * never as unchanged, and the record has no revisions or final workstream.
     */
    repositoryObservation: { const: "unobserved" },
    repositoryUnobservedReason: { type: "string", enum: terminalTurnUnobservedReasons },
    /** Schema 28. What the turn read of its selected sources; absent below 28. */
    loaded: terminalTurnLoadedSchema,
    /** Schema 32. Where the turn's knowledge deliveries are; absent below 32. */
    knowledgeLink: terminalTurnKnowledgeLinkSchema,
  },
  required: [
    "observationId",
    "contextEventId",
    "referenceEventIds",
    "referenceCount",
    "referenceTelemetry",
    "lifecycleStatus",
    "completionResult",
    "providerSessionDigest",
    "providerTurnDigest",
  ],
  dependentRequired: {
    selectedCount: ["pathMentionCount"],
    pathMentionCount: ["selectedCount"],
    repositoryRevisionBefore: [
      "repositoryRevisionAfter",
      "repositoryChanged",
      "finalWorkstreamId",
      "finalWorkstreamRevision",
      "finalWorkstreamSnapshotHash",
    ],
    repositoryRevisionAfter: [
      "repositoryRevisionBefore",
      "repositoryChanged",
      "finalWorkstreamId",
      "finalWorkstreamRevision",
      "finalWorkstreamSnapshotHash",
    ],
    repositoryChanged: [
      "repositoryRevisionBefore",
      "repositoryRevisionAfter",
      "finalWorkstreamId",
      "finalWorkstreamRevision",
      "finalWorkstreamSnapshotHash",
    ],
    finalWorkstreamId: [
      "repositoryRevisionBefore",
      "repositoryRevisionAfter",
      "repositoryChanged",
      "finalWorkstreamRevision",
      "finalWorkstreamSnapshotHash",
    ],
    finalWorkstreamRevision: [
      "repositoryRevisionBefore",
      "repositoryRevisionAfter",
      "repositoryChanged",
      "finalWorkstreamId",
      "finalWorkstreamSnapshotHash",
    ],
    finalWorkstreamSnapshotHash: [
      "repositoryRevisionBefore",
      "repositoryRevisionAfter",
      "repositoryChanged",
      "finalWorkstreamId",
      "finalWorkstreamRevision",
    ],
  },
  // Only the Stop hook checks completion: any other ending is `not_checked`, and a Stop-hook
  // ending is never `not_checked`.
  if: {
    properties: { ending: { type: "string", enum: terminalTurnEndingsWithoutStop } },
    required: ["ending"],
  },
  then: { properties: { completionResult: { const: "not_checked" } } },
  else: { properties: { completionResult: { type: "string", enum: ["allowed", "blocked"] } } },
  allOf: terminalTurnObservedUnobservedRules,
  additionalProperties: false,
} as const;

/**
 * An envelope invariant: below schema 12, `terminal.turn.observed` keeps the shape older readers
 * accept, with no `ending` and a Stop-gate verdict. The payload schema ignores the envelope
 * version.
 */
export const terminalTurnObservedBeforeV12 = {
  if: {
    properties: {
      type: { const: "terminal.turn.observed" },
      schemaVersion: { type: "integer", maximum: 11 },
    },
    required: ["type", "schemaVersion"],
  },
  then: {
    properties: {
      payload: {
        type: "object",
        properties: { completionResult: { type: "string", enum: ["allowed", "blocked"] } },
        propertyNames: { not: { const: "ending" } },
      },
    },
  },
} as const;

/** Keeps `appliedInstructions` out of the envelope versions older readers accept. */
export const terminalContextPreparedBeforeV15 = {
  if: {
    properties: {
      type: { const: "terminal.context.prepared" },
      schemaVersion: { type: "integer", maximum: 14 },
    },
    required: ["type", "schemaVersion"],
  },
  then: {
    properties: {
      payload: { type: "object", propertyNames: { not: { const: "appliedInstructions" } } },
    },
  },
} as const;

/** Keeps `convergenceStopShown` out of the envelope versions older readers accept (ADR-0852). */
export const terminalContextPreparedBeforeV27 = {
  if: {
    properties: {
      type: { const: "terminal.context.prepared" },
      schemaVersion: { type: "integer", maximum: 26 },
    },
    required: ["type", "schemaVersion"],
  },
  then: {
    properties: {
      payload: { type: "object", propertyNames: { not: { const: "convergenceStopShown" } } },
    },
  },
} as const;

/** Keeps `loaded` out of the envelope versions older readers accept (ADR-0852). */
export const terminalTurnObservedBeforeV28 = {
  if: {
    properties: {
      type: { const: "terminal.turn.observed" },
      schemaVersion: { type: "integer", maximum: 27 },
    },
    required: ["type", "schemaVersion"],
  },
  then: {
    properties: {
      payload: { type: "object", propertyNames: { not: { const: "loaded" } } },
    },
  },
} as const;

/** Schema 32 adds the knowledge link; an event below 32 may not carry it. */
export const terminalTurnObservedBeforeV32 = {
  if: {
    properties: {
      type: { const: "terminal.turn.observed" },
      schemaVersion: { type: "integer", maximum: 31 },
    },
    required: ["type", "schemaVersion"],
  },
  then: {
    properties: {
      payload: { type: "object", propertyNames: { not: { const: "knowledgeLink" } } },
    },
  },
} as const;

export type TerminalContextPreparedEventPayload = FromSchema<
  typeof terminalContextPreparedEventPayloadSchema
>;
export type TerminalReferenceObservedEventPayload = FromSchema<
  typeof terminalReferenceObservedEventPayloadSchema
>;
export type TerminalTurnObservedEventPayload = FromSchema<
  typeof terminalTurnObservedEventPayloadSchema
>;
