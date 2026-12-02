/**
 * The core link: messages between the session host and the resident Lervo application process,
 * which the session host runs as its child and reaches over the child's standard streams, one
 * JSON message per line. The session host asks; the core answers each request by its `id`. The
 * one message that answers no request is `core.changed`, which a core sends only after
 * `changes.watch`.
 */
import type { FromSchema } from "json-schema-to-ts";

import { applicationCommandNames } from "./application-results.js";
import { providerIdSchema } from "./application-workspace-results.js";
import { codeSchema, epochMillisecondsSchema, identifierSchema } from "./primitives.js";
import { decodedContentSchema } from "./core-link-decoded.js";
import { sentImagesSchema } from "./image.js";
import { watchedListNames } from "./lists-changed.js";
import { conversationModeSchema } from "./session.js";
import { choiceAnswersSchema } from "./choices.js";
import {
  backgroundCountsSchema,
  decoderDecodedResponseSchema,
  roomDeliverySchema,
} from "./core-link-decoder-answer.js";

const requestIdSchema = { type: "integer", minimum: 1 } as const;
const textSchema = { type: "string", maxLength: 262144 } as const;

function request<
  const Title extends string,
  const Kind extends string,
  const Properties extends Record<string, unknown>,
  const Required extends readonly string[],
>(title: Title, kind: Kind, properties: Properties, required: Required) {
  return {
    title,
    type: "object",
    additionalProperties: false,
    required: ["kind", "id", ...required],
    properties: { kind: { type: "string", enum: [kind] }, id: requestIdSchema, ...properties },
  } as const;
}

export const coreCommandRequestSchema = request(
  "CoreCommandRequest",
  "core.command",
  {
    command: { type: "string", enum: applicationCommandNames },
    arguments: { type: "object", maxProperties: 16 },
  },
  ["command", "arguments"],
);

export const coreOpenRequestSchema = request(
  "CoreOpenRequest",
  "core.open",
  { workspaceId: identifierSchema, mode: conversationModeSchema },
  ["workspaceId"],
);

export const decoderOpenRequestSchema = request(
  "DecoderOpenRequest",
  "decoder.open",
  {
    decoderId: identifierSchema,
    provider: providerIdSchema,
    /**
     * The hosted session the decoder serves, so the core records its turns' usage. The session
     * host sends it only to a core that advertised `decoder.session`.
     */
    sessionId: identifierSchema,
    /**
     * Whether the session host performs the deliveries the decoder's answers carry (Lervo ADE
     * rooms). It sends it only to a core that advertised `decoder.deliveries`.
     */
    deliveries: { type: "boolean" },
    /**
     * Whether the session host reads a peer message's `origin`, so the core names the conversation a
     * turn crossed from (ADR-0670). It sends it only to a core that advertised
     * `decoder.peer_origin`.
     */
    peerOrigin: { type: "boolean" },
    /**
     * Whether the session host shows the provider's background work, so `decoder.output` answers
     * carry its snapshots. It sends it only to a core that advertised `session.background`.
     */
    background: { type: "boolean" },
    /**
     * Whether the session host shows what a turn does between its items, so `decoder.output`
     * answers carry its changes. It sends it only to a core that advertised `session.activity`.
     */
    activity: { type: "boolean" },
  },
  ["decoderId", "provider"],
);

/** Asks the decoder for the bytes that stop the provider's running turn, as `input`. */
export const decoderInterruptRequestSchema = request(
  "DecoderInterruptRequest",
  "decoder.interrupt",
  { decoderId: identifierSchema },
  ["decoderId"],
);

/**
 * Asks the decoder for the bytes of the user's message, as `input`. `images` goes only to a core
 * that advertised `decoder.images`.
 */
export const decoderSendRequestSchema = request(
  "DecoderSendRequest",
  "decoder.send",
  {
    decoderId: identifierSchema,
    text: textSchema,
    images: sentImagesSchema,
    /** The delivery this text performs, so the core shows it as its sender's (Lervo ADE rooms). */
    deliveryId: identifierSchema,
  },
  ["decoderId", "text"],
);

/** Provider output as Base64, because a chunk may end inside a character. */
export const decoderOutputRequestSchema = request(
  "DecoderOutputRequest",
  "decoder.output",
  { decoderId: identifierSchema, data: { type: "string", maxLength: 1398104 } },
  ["decoderId", "data"],
);

/**
 * Encodes the person's answers to a question with choices. A core that advertises
 * `decoder.questions` shows a provider's questions with choices and answers its other requests in
 * `decoder.output`'s `input`, so the session host may launch the provider to ask through its stream.
 */
export const decoderAnswerRequestSchema = request(
  "DecoderAnswerRequest",
  "decoder.answer",
  { decoderId: identifierSchema, requestId: identifierSchema, answers: choiceAnswersSchema },
  ["decoderId", "requestId", "answers"],
);

export const decoderCloseRequestSchema = request(
  "DecoderCloseRequest",
  "decoder.close",
  { decoderId: identifierSchema },
  ["decoderId"],
);

/**
 * A page of the provider's own transcript of a workspace's session, which the session host
 * rebuilds the native conversation's index from. The session host sends it only for a launch the
 * core marked with `transcript`, so an older core never receives it.
 */
export const transcriptReadRequestSchema = request(
  "TranscriptReadRequest",
  "transcript.read",
  {
    workspaceId: identifierSchema,
    offset: { type: "integer", minimum: 0 },
    limit: { type: "integer", minimum: 1, maximum: 500 },
    /** As `decoder.open`'s `peerOrigin`, for the items of the page. */
    peerOrigin: { type: "boolean" },
  },
  ["workspaceId", "offset", "limit"],
);

/**
 * The session host's report that a hosted session's process ended. It sends it only to a core
 * whose `workspace.list` advertises `session.exited`, so an older core never receives it. The
 * core records `terminal.session.ended` unless the provider's own `SessionEnd` hook already did.
 *
 * One session runs again under a new decoder, so `decoderId` says which run ended; the session
 * host sends it only to a core that advertises `session.decoder`, and omits it for a run whose
 * decoder the core never opened. Before the report, the session host closes the run's decoder
 * (`decoder.close`) on a core that advertises `room.interrupted`, which says that the core
 * closes a turn its session ended in as interrupted, without routing it.
 */
export const sessionExitedRequestSchema = request(
  "SessionExitedRequest",
  "session.exited",
  {
    sessionId: identifierSchema,
    /** The process exit code, or null after a signal. */
    exitCode: { oneOf: [{ type: "integer", minimum: 0, maximum: 255 }, { type: "null" }] },
    /** The decoder of the run that ended, as `decoder.open` named it. */
    decoderId: identifierSchema,
    /**
     * The background tasks still running when the process ended, by kind. Sent only to a core
     * that advertises `session.background`, and absent when the session could not observe them.
     */
    backgroundTasks: backgroundCountsSchema,
  },
  ["sessionId", "exitCode"],
);

/**
 * Asks the core to report, from now on, each list of the interface that changes outside this
 * link: a `core.changed` message per change, with no `id`. The session host sends it only to a
 * core whose `workspace.list` advertises `changes.watch`, once per resident process, so a core
 * never sends a message an older session host cannot validate.
 */
export const changesWatchRequestSchema = request("ChangesWatchRequest", "changes.watch", {}, []);

/**
 * Asks the core to send, from now on, each turn it starts by itself: a `core.turns` message with no
 * `id` (ADR-0700). The session host sends it only to a core that advertises `turns.watch`, once per
 * resident process, so an older session host never receives a message it cannot validate.
 */
export const turnsWatchRequestSchema = request(
  "TurnsWatchRequest",
  "turns.watch",
  {
    /**
     * Every session whose turn runs now. A turn the core gave out and that runs in none of them was
     * cut off, as when the session host ended in the middle of it.
     */
    running: { type: "array", maxItems: 512, uniqueItems: true, items: identifierSchema },
    /**
     * Every session of which the session host cannot tell whether its turn runs. Its work is not
     * started again; the owner's list shows it.
     */
    unknown: { type: "array", maxItems: 512, uniqueItems: true, items: identifierSchema },
  },
  ["running", "unknown"],
);

/**
 * How a turn of `core.turns` went (ADR-0700). `written`: the session's provider has it, which is
 * also said again for a turn the session host finds already written. `returned`: it reached no
 * provider. `unknown`: the session host was cut off while it wrote, and the conversation's own
 * record does not show whether the turn is there, so it is not sent again. `sessionId` is named with
 * `written`, and `code` otherwise.
 */
export const turnsReportRequestSchema = request(
  "TurnsReportRequest",
  "turns.report",
  {
    deliveryId: identifierSchema,
    outcome: { type: "string", enum: ["written", "returned", "unknown"] },
    sessionId: identifierSchema,
    code: { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" },
  },
  ["deliveryId", "outcome"],
);

/**
 * Core-link requests and request fields beyond the base ones that a core advertises in
 * `workspace.list`'s `commands`, beside its application commands, so a session host sends them
 * only to a core that answers them. `decoder.session` names `decoder.open`'s `sessionId`,
 * `decoder.images` names `decoder.send`'s `images`, `workspace.participants` names
 * `workspace.start`'s `participants`, `decoder.peer_origin` names the `peerOrigin` of
 * `decoder.open` and `transcript.read`, and `room.running` names `room.join`'s
 * `runningSessionIds`. `session.background` names `decoder.open`'s `background` and
 * `session.exited`'s `backgroundTasks`, and `session.activity` names `decoder.open`'s `activity`.
 * `room.interrupted` names no request: a core that advertises it closes a
 * delivered turn that shows no end as interrupted and routes nothing the turn said, so a session
 * host may close a decoder when its session's process ends.
 */
export const advertisedCoreRequestNames = [
  "session.exited",
  "session.decoder",
  "decoder.session",
  "decoder.interrupt",
  "decoder.images",
  "workspace.participants",
  "decoder.deliveries",
  "decoder.questions",
  "decoder.peer_origin",
  "changes.watch",
  "turns.watch",
  "room.running",
  "room.interrupted",
  "session.background",
  "session.activity",
] as const;

export const coreLinkRequestSchemas = [
  coreCommandRequestSchema,
  coreOpenRequestSchema,
  transcriptReadRequestSchema,
  sessionExitedRequestSchema,
  changesWatchRequestSchema,
  turnsWatchRequestSchema,
  turnsReportRequestSchema,
  decoderOpenRequestSchema,
  decoderSendRequestSchema,
  decoderInterruptRequestSchema,
  decoderOutputRequestSchema,
  decoderAnswerRequestSchema,
  decoderCloseRequestSchema,
] as const;

export const coreLinkRequestSchema = {
  title: "CoreLinkRequest",
  oneOf: coreLinkRequestSchemas,
} as const;

/** The process a hosted session runs, as the provider's adapter prepared it. */
export const coreLaunchSchema = {
  title: "CoreLaunch",
  type: "object",
  additionalProperties: false,
  required: [
    "sessionId",
    "workspaceId",
    "conversationMode",
    "provider",
    "program",
    "arguments",
    "environment",
    "workingDirectory",
    "initialInput",
  ],
  properties: {
    sessionId: identifierSchema,
    workspaceId: identifierSchema,
    conversationMode: conversationModeSchema,
    provider: providerIdSchema,
    program: { type: "string", minLength: 1, maxLength: 4096 },
    arguments: { type: "array", maxItems: 256, items: { type: "string", maxLength: 262144 } },
    environment: {
      type: "object",
      maxProperties: 64,
      additionalProperties: { type: "string", maxLength: 32768 },
    },
    workingDirectory: { type: "string", minLength: 1, maxLength: 4096 },
    initialInput: { oneOf: [textSchema, { type: "null" }] },
    /** Variables the session host must not pass on from its own environment. */
    environmentRemove: {
      type: "array",
      maxItems: 64,
      items: { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]{0,127}$" },
    },
    /** Whether `transcript.read` can read this session's provider transcript. */
    transcript: { type: "boolean" },
  },
} as const;

export const coreResultResponseSchema = {
  title: "CoreResultResponse",
  type: "object",
  additionalProperties: false,
  required: ["kind", "id", "result"],
  properties: {
    kind: { type: "string", enum: ["core.result"] },
    id: requestIdSchema,
    result: { type: "object", maxProperties: 32 },
    launch: coreLaunchSchema,
  },
} as const;

export const coreFailedResponseSchema = {
  title: "CoreFailedResponse",
  type: "object",
  additionalProperties: false,
  required: ["kind", "id", "code"],
  properties: {
    kind: { type: "string", enum: ["core.failed"] },
    id: requestIdSchema,
    code: codeSchema,
    /**
     * The stage that failed: a start's `workspace`, `workstream`, or `launch`, or `changes` when
     * `workspace.restore` could not put the kept changes back in the new worktree.
     */
    stage: { type: "string", enum: ["workspace", "workstream", "launch", "changes"] },
  },
} as const;

/** Answers `transcript.read`: complete items, oldest first, and whether the transcript ended. */
export const transcriptPageResponseSchema = {
  title: "TranscriptPageResponse",
  type: "object",
  additionalProperties: false,
  required: ["kind", "id", "items", "complete"],
  properties: {
    kind: { type: "string", enum: ["transcript.page"] },
    id: requestIdSchema,
    items: {
      type: "array",
      maxItems: 500,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["content", "createdAtMs"],
        properties: { content: decodedContentSchema, createdAtMs: epochMillisecondsSchema },
      },
    },
    complete: { type: "boolean" },
  },
} as const;

/**
 * A list the interface shows may differ from the core's last answer, because something outside
 * this link changed what it reads: the CLI, another session, or Lervo itself. It answers no
 * request, so it has no `id`, and it names only the list and the project, never a path or what
 * changed. `workspaces` covers `workspace.list` and `repository.list`; `agents` covers one
 * project's `agents.list`, or every project's when `projectId` is absent.
 */
export const coreChangedMessageSchema = {
  title: "CoreChangedMessage",
  type: "object",
  additionalProperties: false,
  required: ["kind", "list"],
  properties: {
    kind: { type: "string", enum: ["core.changed"] },
    list: { type: "string", enum: watchedListNames },
    projectId: identifierSchema,
  },
} as const;

/**
 * Turns the core starts by itself, for a session host that asked with `turns.watch`. Each is
 * performed as one a decoder's answer carries. A `deliveryId` the session host already has, waiting
 * or written, is the same turn: it is not performed again, and one it wrote is reported again.
 */
export const coreTurnsMessageSchema = {
  title: "CoreTurnsMessage",
  type: "object",
  additionalProperties: false,
  required: ["kind", "deliveries"],
  properties: {
    kind: { type: "string", enum: ["core.turns"] },
    deliveries: { type: "array", minItems: 1, maxItems: 16, items: roomDeliverySchema },
  },
} as const;

export const coreLinkResponseSchemas = [
  coreResultResponseSchema,
  coreFailedResponseSchema,
  decoderDecodedResponseSchema,
  transcriptPageResponseSchema,
  coreChangedMessageSchema,
  coreTurnsMessageSchema,
] as const;

export const coreLinkResponseSchema = {
  title: "CoreLinkResponse",
  oneOf: coreLinkResponseSchemas,
} as const;

export type CoreLinkRequest = FromSchema<typeof coreLinkRequestSchema>;
export type CoreLinkResponse = FromSchema<typeof coreLinkResponseSchema>;
export type CoreLaunch = FromSchema<typeof coreLaunchSchema>;
