/**
 * The core link: messages between the session host and the resident Lervo application process,
 * which the session host runs as its child and reaches over the child's standard streams, one
 * JSON message per line. The session host asks; the core answers each request by its `id`. The
 * one message that answers no request is `core.changed`, which a core sends only after
 * `changes.watch`.
 */
import type { FromSchema } from "json-schema-to-ts";

import { applicationCommandNames, baseApplicationCommandNames } from "./application-results.js";
import { providerIdSchema } from "./application-workspace-results.js";
import { codeSchema, identifierSchema } from "./primitives.js";
import { watchedListNames } from "./lists-changed.js";
import { conversationModeSchema } from "./session.js";
import {
  decoderAnswerRequestSchema,
  decoderSendRequestSchema,
  messageReadRequestSchema,
} from "./core-link-owner-words.js";
import {
  backgroundCountsSchema,
  decoderDecodedResponseSchema,
} from "./core-link-decoder-answer.js";
import { coreLaunchSchema } from "./core-link-launch.js";
import { request, requestIdSchema } from "./core-link-request.js";
import {
  coreNoticesMessageSchema,
  coreTurnsMessageSchema,
  sessionStoppedRequestSchema,
  turnsEndedRequestSchema,
  turnsReportRequestSchema,
  turnsUnwatchRequestSchema,
  turnsWatchRequestSchema,
} from "./core-link-turns.js";
import {
  transcriptPageResponseSchema,
  transcriptReadRequestSchema,
} from "./core-link-transcript.js";

export const coreCommandRequestSchema = request(
  "CoreCommandRequest",
  "core.command",
  {
    command: { type: "string", enum: applicationCommandNames },
    arguments: { type: "object", maxProperties: 16 },
  },
  ["command", "arguments"],
);

/** The most sessions a request names in `runningSessionIds` or in `claimedSessionDigests`. */
export const MAXIMUM_NAMED_SESSIONS = 256;

export const coreOpenRequestSchema = request(
  "CoreOpenRequest",
  "core.open",
  {
    workspaceId: identifierSchema,
    mode: conversationModeSchema,
    /**
     * The session host carries the conversation's index to a session that continues another, so
     * the core may start one past the transcript bound (ADR-0821). `room.join` takes the same
     * argument. A session host sends it only to a core that advertises `session.continues`.
     */
    carriesContinues: { type: "boolean" },
    /**
     * The sessions other session hosts of the user claim, each by the SHA-256 of its ID as its
     * claim file is named. The core counts them as running: it starts no session in their place
     * and removes no record of them. `room.join` takes the same argument. A session host sends it
     * only to a core that advertises `session.claimed`.
     */
    claimedSessionDigests: {
      type: "array",
      maxItems: MAXIMUM_NAMED_SESSIONS,
      items: { type: "string", pattern: "^[0-9a-f]{64}$" },
    },
  },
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
     * Whether the session host reads a peer message's `fromAgentId`, so the core names the agent
     * that sent a turn it delivered, from its own record of the delivery (pli_79b5ffe8). It sends it
     * only to a core that advertised `decoder.peer_sender`.
     */
    peerSender: { type: "boolean" },
    /**
     * Whether the interface knows the `answer_held` notice, which marks an answer that a
     * provider's hook held (ADR-0985); without it the core leaves the notice out. The session host
     * sends it only to a core that advertised `decoder.held_answers`.
     */
    heldAnswers: { type: "boolean" },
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
    /**
     * Whether the session host wants the bytes that stop a turn with the opening's answer, so it
     * stops the provider without waiting for the core. It sends it only to a core that advertised
     * `decoder.stop_input`.
     */
    stopInput: { type: "boolean" },
    /**
     * Whether a turn runs in the session the decoder opens for: the session host moved the decoder
     * off a replaced process inside the turn, at a line boundary (pli_394cf43f). The core's decoder
     * then stops the turn on request and does not show again the whole copy of a message it already
     * streamed. It sends it only to a core that advertised `decoder.in_turn`.
     */
    inTurn: { type: "boolean" },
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

/** Provider output as Base64, because a chunk may end inside a character. */
export const decoderOutputRequestSchema = request(
  "DecoderOutputRequest",
  "decoder.output",
  { decoderId: identifierSchema, data: { type: "string", maxLength: 1398104 } },
  ["decoderId", "data"],
);

export const decoderCloseRequestSchema = request(
  "DecoderCloseRequest",
  "decoder.close",
  { decoderId: identifierSchema },
  ["decoderId"],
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
 * The session host's report that it ended a command of a hosted session because the command took
 * more memory than one may (ADR-0956). The core keeps it until the session's agent reads why. The
 * session host sends it only to a core whose `workspace.list` advertises
 * `session.command_outgrew`.
 */
export const sessionCommandOutgrewRequestSchema = request(
  "SessionCommandOutgrewRequest",
  "session.command_outgrew",
  {
    sessionId: identifierSchema,
    /** The file name of the program that held the most of it. */
    program: { type: "string", minLength: 1, maxLength: 255 },
    /** What the command took with everything it started, and what one command may take. */
    bytes: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    limitBytes: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    /** False when some of its processes still ran after they were killed. */
    ended: { type: "boolean" },
  },
  ["sessionId", "program", "bytes", "limitBytes", "ended"],
);

/**
 * Asks the core to report, from now on, each list of the interface that changes outside this
 * link: a `core.changed` message per change, with no `id`. The session host sends it only to a
 * core whose `workspace.list` advertises `changes.watch`, once per resident process, so a core
 * never sends a message an older session host cannot validate.
 */
export const changesWatchRequestSchema = request("ChangesWatchRequest", "changes.watch", {}, []);

/**
 * Core-link requests and request fields beyond the base ones that a core advertises in
 * `workspace.list`'s `commands`, beside its application commands, so a session host sends them
 * only to a core that answers them. `decoder.session` names `decoder.open`'s `sessionId`,
 * `decoder.images` names `decoder.send`'s `images`, `workspace.participants` names
 * `workspace.start`'s `participants`, `decoder.peer_origin` names the `peerOrigin` of
 * `decoder.open` and `transcript.read`, `decoder.peer_sender` names their `peerSender`,
 * `decoder.held_answers` names their `heldAnswers`, and `room.running` names `room.join`'s
 * `runningSessionIds`. `session.background` names `decoder.open`'s `background` and
 * `session.exited`'s `backgroundTasks`, and `session.activity` names `decoder.open`'s `activity`.
 * `decoder.stop_input` names `decoder.open`'s `stopInput`, and `decoder.in_turn` its `inTurn`.
 * `session.continues` names `core.open`'s
 * and `room.join`'s `carriesContinues`, without which the core never starts a session that
 * continues another (ADR-0821). `session.claimed` names their `claimedSessionDigests`.
 * `decoder.message_id` names `decoder.send`'s `messageId`, `decoder.pressed_at` names its
 * `pressedAtMs`, and `core.notices` names `turns.watch`'s `notices`: a core that knows message
 * numbers may still end the link on these two fields, so each has its own name. `core.work_next`
 * names `turns.watch`'s `nextSteps` (ADR-0731) for the same reason. `work.read_people` says
 * `work.read` takes and answers null for `fromAgentId` and `toAgentId`, the person, and never for
 * Lervo, which `work_next` names `lervo` (pli_ea026e37): an older core answers `work: null` to such
 * a request, which an interface would show as a failure.
 * `turns.unread` names `turns.ended`'s `unread`.
 * `room.interrupted` names no request: a core that advertises it closes a
 * delivered turn that shows no end as interrupted and routes nothing the turn said, so a session
 * host may close a decoder when its session's process ends.
 */
export const advertisedCoreRequestNames = [
  "session.exited",
  "session.command_outgrew",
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
  "session.stopped",
  "turns.ended",
  "turns.unread",
  "turns.unwatch",
  "room.running",
  "room.interrupted",
  "session.background",
  "session.activity",
  "decoder.stop_input",
  "decoder.in_turn",
  "decoder.message_id",
  "decoder.pressed_at",
  "core.notices",
  "core.work_next",
  "message.read",
  "decoder.peer_sender",
  "work.read_people",
  "session.continues",
  "session.claimed",
  "transcript.resume",
  "decoder.held_answers",
] as const;

/**
 * What a core names in `workspace.list`'s `commands`: every application command and core-link
 * request a session host sends only to a core that names it. The base commands are not among them,
 * since every session host sends those unasked and the names have a bound.
 */
export const advertisedNames: readonly string[] = [
  ...applicationCommandNames.filter(
    (name) => !(baseApplicationCommandNames as readonly string[]).includes(name),
  ),
  ...advertisedCoreRequestNames,
];

export const coreLinkRequestSchemas = [
  coreCommandRequestSchema,
  coreOpenRequestSchema,
  transcriptReadRequestSchema,
  sessionExitedRequestSchema,
  sessionCommandOutgrewRequestSchema,
  changesWatchRequestSchema,
  turnsWatchRequestSchema,
  turnsReportRequestSchema,
  sessionStoppedRequestSchema,
  turnsEndedRequestSchema,
  turnsUnwatchRequestSchema,
  decoderOpenRequestSchema,
  decoderSendRequestSchema,
  decoderInterruptRequestSchema,
  decoderOutputRequestSchema,
  decoderAnswerRequestSchema,
  messageReadRequestSchema,
  decoderCloseRequestSchema,
] as const;

export const coreLinkRequestSchema = {
  title: "CoreLinkRequest",
  oneOf: coreLinkRequestSchemas,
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

export const coreLinkResponseSchemas = [
  coreResultResponseSchema,
  coreFailedResponseSchema,
  decoderDecodedResponseSchema,
  transcriptPageResponseSchema,
  coreChangedMessageSchema,
  coreNoticesMessageSchema,
  coreTurnsMessageSchema,
] as const;

export const coreLinkResponseSchema = {
  title: "CoreLinkResponse",
  oneOf: coreLinkResponseSchemas,
} as const;

export type CoreLinkRequest = FromSchema<typeof coreLinkRequestSchema>;
export type CoreLinkResponse = FromSchema<typeof coreLinkResponseSchema>;
