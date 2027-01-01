/**
 * The results of the room commands of the core link (Lervo ADE rooms, "The core link and the
 * session host"): an agent joining a conversation, and where the owner's turn goes.
 */
import type { FromSchema } from "json-schema-to-ts";

import { identifierSchema } from "./primitives.js";

/** How many agents one conversation holds: those it started with and those who joined. */
export const MAXIMUM_ROOM_AGENTS = 16;

/** The most waits a session names, the earliest deadline first. */
export const MAXIMUM_SESSION_WAITS = 32;

/**
 * A wait the session's agent handed Lervo in this conversation (`lervo work wait`, ADR-0730), while
 * it holds. A `run` is a command Lervo runs for the agent, so the agent's work runs; a `time` and
 * a `landed`, a commit the default branch is to hold, run nothing.
 */
export const sessionWaitSchema = {
  title: "SessionWait",
  type: "object",
  required: ["itemId", "title", "on", "since", "until"],
  properties: {
    /** The work record that waits, and its title, which says what for. */
    itemId: identifierSchema,
    title: { type: "string", maxLength: 1024 },
    on: { enum: ["run", "time", "landed"] },
    /** When it began, and when it ends at the latest. */
    since: { type: "string", minLength: 1, maxLength: 64 },
    until: { type: "string", minLength: 1, maxLength: 64 },
  },
} as const;

/** One participant's session in a conversation. */
export const roomSessionSchema = {
  title: "RoomSession",
  type: "object",
  required: ["agentId", "sessionId", "access"],
  properties: {
    agentId: identifierSchema,
    sessionId: identifierSchema,
    /** `write` for the lead, `read` for an agent that joined. */
    access: { enum: ["write", "read"] },
    /** What its agent handed Lervo and still waits for. Absent for none, or from an older core. */
    waits: { type: "array", maxItems: MAXIMUM_SESSION_WAITS, items: sessionWaitSchema },
    /**
     * The core has not read the records that name its waits yet, as right after it started, so
     * absent `waits` say nothing: the interface goes on showing those it knew.
     */
    waitsUnread: { const: true },
  },
} as const;

/** `room.join`: the agent's session in the conversation, whose launch the answer carries. */
export const roomJoinResultSchema = {
  title: "RoomJoinResult",
  type: "object",
  required: ["workspaceId", "sessionId", "agentId", "provider", "resumed"],
  properties: {
    workspaceId: identifierSchema,
    sessionId: identifierSchema,
    agentId: identifierSchema,
    provider: { type: "string", minLength: 1, maxLength: 32 },
    /** Whether the agent's earlier session in the conversation continues. */
    resumed: { type: "boolean" },
    /**
     * The session is the conversation's own: the lead of a conversation it started, whose session
     * opens from the delivered first turn (Lervo ADE rooms, slice 2). Absent for an agent that joins.
     */
    lead: { const: true },
  },
} as const;

/** `room.route`: the agents an owner's turn goes to, in order; empty for the lead without one. */
export const roomRouteResultSchema = {
  title: "RoomRouteResult",
  type: "object",
  required: ["agents"],
  properties: {
    agents: { type: "array", maxItems: MAXIMUM_ROOM_AGENTS, items: identifierSchema },
  },
} as const;

/** The most answers `room.answers` lists, newest first. */
export const MAXIMUM_ROOM_ANSWERS = 50;

/**
 * `room.answers`: the turns a conversation's lead answered in other conversations, each a mention
 * delivered to it there, newest first (Lervo ADE rooms, "Mentioning across conversations"). The
 * core reads them from the rooms' schema-15 records; a repository without them answers none.
 */
export const roomAnswersResultSchema = {
  title: "RoomAnswersResult",
  type: "object",
  required: ["answers"],
  properties: {
    answers: {
      type: "array",
      maxItems: MAXIMUM_ROOM_ANSWERS,
      items: {
        type: "object",
        required: ["mentionId", "workspaceId", "fromAgentId", "deliveredAt"],
        properties: {
          mentionId: identifierSchema,
          /** The conversation the answer is in. */
          workspaceId: identifierSchema,
          /** The agent whose mention the lead answered there. */
          fromAgentId: identifierSchema,
          deliveredAt: { type: "string", minLength: 1, maxLength: 64 },
        },
      },
    },
  },
} as const;

export type SessionWait = FromSchema<typeof sessionWaitSchema>;
export type RoomSession = FromSchema<typeof roomSessionSchema>;
export type RoomJoinResult = FromSchema<typeof roomJoinResultSchema>;
export type RoomRouteResult = FromSchema<typeof roomRouteResultSchema>;
export type RoomAnswersResult = FromSchema<typeof roomAnswersResultSchema>;
