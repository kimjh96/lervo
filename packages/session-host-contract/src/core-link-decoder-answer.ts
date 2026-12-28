/**
 * What the core answers a decoder request with: the decoded events, the bytes to write, the turns
 * for other agents of the conversation, and the provider's background work. Also the counts of
 * that work a session's exit report carries (Lervo ADE sessions, "In background").
 */
import { epochMillisecondsSchema, identifierSchema } from "./primitives.js";
import { decodedEventSchema } from "./core-link-decoded.js";

const requestIdSchema = { type: "integer", minimum: 1 } as const;

/** The most background tasks one snapshot names; the provider's own list may hold more. */
export const MAX_BACKGROUND_TASKS = 32;
/** The most characters of a background task's description a snapshot carries. */
export const MAX_BACKGROUND_DESCRIPTION = 200;

/** What a background task is, as the provider declares it; `other` for anything else. */
export const backgroundKindSchema = {
  type: "string",
  enum: ["command", "subagent", "monitor", "other"],
} as const;

/**
 * Work the agent left running beyond its turn. `id` is the provider's own task ID, which stays
 * between the core and the session host; `description` is the provider's words for it, which
 * Lervo shows and never stores.
 */
export const backgroundTaskSchema = {
  title: "BackgroundTask",
  type: "object",
  additionalProperties: false,
  required: ["id", "kind", "description", "startedAtMs"],
  properties: {
    id: { type: "string", minLength: 1, maxLength: 128 },
    kind: backgroundKindSchema,
    description: { type: "string", maxLength: MAX_BACKGROUND_DESCRIPTION },
    /** When the decoder first saw the task, since the provider reports no start time. */
    startedAtMs: epochMillisecondsSchema,
  },
} as const;

/** Every background task the provider runs now, as its latest report named them. */
export const backgroundSnapshotSchema = {
  title: "BackgroundSnapshot",
  type: "object",
  additionalProperties: false,
  required: ["tasks"],
  properties: {
    tasks: { type: "array", maxItems: MAX_BACKGROUND_TASKS, items: backgroundTaskSchema },
  },
} as const;

/** How many background tasks of each kind were still running, without what they were. */
export const backgroundCountsSchema = {
  title: "BackgroundCounts",
  type: "object",
  additionalProperties: false,
  required: ["command", "subagent", "monitor", "other"],
  properties: {
    command: { type: "integer", minimum: 0, maximum: 4096 },
    subagent: { type: "integer", minimum: 0, maximum: 4096 },
    monitor: { type: "integer", minimum: 0, maximum: 4096 },
    other: { type: "integer", minimum: 0, maximum: 4096 },
  },
} as const;

/**
 * What the session's turn does between its visible items: thinking, waiting for the model,
 * compacting its context, retrying a failed request with the attempt, or simply working.
 */
export const turnActivitySchema = {
  title: "TurnActivity",
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["state"],
      properties: {
        state: { type: "string", enum: ["working", "thinking", "waiting", "compacting"] },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["state", "attempt"],
      properties: {
        state: { type: "string", enum: ["retrying"] },
        attempt: { type: "integer", minimum: 1, maximum: 1000 },
        /** The most attempts the provider makes, when it says. */
        maxAttempts: { type: "integer", minimum: 1, maximum: 1000 },
        /** How long the provider waits before this attempt, when it says. */
        delayMs: { type: "integer", minimum: 0, maximum: 3600000 },
      },
    },
  ],
} as const;

/** A turn for an agent of the conversation, which joins first when `sessionId` is null. */
export const roomDeliverySchema = {
  title: "RoomDelivery",
  type: "object",
  additionalProperties: false,
  required: ["deliveryId", "workspaceId", "agentId", "sessionId", "text"],
  properties: {
    deliveryId: identifierSchema,
    workspaceId: identifierSchema,
    agentId: identifierSchema,
    sessionId: { oneOf: [identifierSchema, { type: "null" }] },
    text: { type: "string", minLength: 1, maxLength: 65536 },
  },
} as const;

export const decoderDecodedResponseSchema = {
  title: "DecoderDecodedResponse",
  type: "object",
  additionalProperties: false,
  required: ["kind", "id", "events"],
  properties: {
    kind: { type: "string", enum: ["decoder.decoded"] },
    id: requestIdSchema,
    events: { type: "array", maxItems: 4096, items: decodedEventSchema },
    /**
     * The Base64 bytes to write to the provider's standard input: for `decoder.send` and
     * `decoder.answer`, the message or the answer; for `decoder.output`, the answers the decoder
     * gives without asking, such as allowing a tool.
     */
    input: { type: "string", maxLength: 1398104 },
    /**
     * The Base64 bytes that stop the provider's running turn, whichever it is, for a
     * `decoder.open` with `stopInput`. Absent for a provider that cannot stop one.
     */
    stopInput: { type: "string", maxLength: 65536 },
    /**
     * Says, for a `decoder.open` with `renews`, that the session's provider started from settings no
     * launch writes any more, which only another start changes (ADR-1065). Absent otherwise, also
     * when the core could not read them.
     */
    settingsOutdated: { type: "boolean" },
    /**
     * Turns for the session host to give other agents of the conversation, only for a decoder
     * opened with `deliveries` (Lervo ADE rooms, "The core link and the session host").
     */
    deliveries: { type: "array", maxItems: 16, items: roomDeliverySchema },
    /**
     * The provider's background work, for `decoder.output` of a decoder opened with
     * `background`, and only when this output changed it. Kept apart from `events`, so work left
     * running never makes a session's turn look busy.
     */
    background: backgroundSnapshotSchema,
    /**
     * What the turn does now, for `decoder.output` of a decoder opened with `activity`, and only
     * when this output changed it. Kept apart from `events`, as `background` is.
     */
    activity: turnActivitySchema,
  },
} as const;
