import type { FromSchema } from "json-schema-to-ts";

import {
  codeSchema,
  epochMillisecondsSchema,
  identifierSchema,
  parametersSchema,
  peerOriginSchema,
  sequenceSchema,
} from "./primitives.js";
import { imageMarksSchema } from "./image.js";
import { toolDetailSchema } from "./tool-detail.js";
import { choicesSchema } from "./choices.js";

const itemStateSchema = { enum: ["streaming", "complete"] } as const;
const conversationTextSchema = { type: "string", maxLength: 262144 } as const;

function textItemSchema<Title extends string, Kind extends string>(title: Title, kind: Kind) {
  return {
    title,
    type: "object",
    additionalProperties: false,
    required: ["kind", "itemId", "createdAtMs", "state", "text"],
    properties: {
      kind: { type: "string", enum: [kind] },
      itemId: identifierSchema,
      createdAtMs: epochMillisecondsSchema,
      state: itemStateSchema,
      text: conversationTextSchema,
    },
  } as const;
}

/** The user's message, with what the conversation keeps of the images it carried. */
export const userMessageItemSchema = {
  title: "UserMessageItem",
  type: "object",
  additionalProperties: false,
  required: ["kind", "itemId", "createdAtMs", "state", "text"],
  properties: {
    kind: { type: "string", enum: ["user_message"] },
    itemId: identifierSchema,
    createdAtMs: epochMillisecondsSchema,
    state: itemStateSchema,
    text: conversationTextSchema,
    images: imageMarksSchema,
  },
} as const;
export const agentMessageItemSchema = textItemSchema("AgentMessageItem", "agent_message");
/** The agent's question, with its choices when the person can answer it in the interface. */
export const questionItemSchema = {
  title: "QuestionItem",
  type: "object",
  additionalProperties: false,
  required: ["kind", "itemId", "createdAtMs", "state", "text"],
  properties: {
    kind: { type: "string", enum: ["question"] },
    itemId: identifierSchema,
    createdAtMs: epochMillisecondsSchema,
    state: itemStateSchema,
    text: conversationTextSchema,
    choices: choicesSchema,
  },
} as const;

/** A message another agent session sent this one, such as through Claude Code's SendMessage. */
export const peerMessageItemSchema = {
  title: "PeerMessageItem",
  type: "object",
  additionalProperties: false,
  required: ["kind", "itemId", "createdAtMs", "state", "from", "text"],
  properties: {
    kind: { type: "string", enum: ["peer_message"] },
    itemId: identifierSchema,
    createdAtMs: epochMillisecondsSchema,
    state: { type: "string", enum: ["complete"] },
    /** The sending session's name, as the provider reported it. */
    from: { type: "string", minLength: 1, maxLength: 128 },
    text: conversationTextSchema,
    /** The conversation a turn crossed from, and how it relates to this one (ADR-0670). */
    origin: peerOriginSchema,
    /**
     * The agent that sent a turn Lervo delivered, as Lervo's own record of the delivery names it;
     * absent for a provider's peer message, whose `from` the session chose (pli_79b5ffe8).
     */
    fromAgentId: identifierSchema,
  },
} as const;

/**
 * One tool call: its name and status, and a bounded detail of what it acted on and showed. The
 * full input and output stay in the provider's transcript.
 */
export const toolActivityItemSchema = {
  title: "ToolActivityItem",
  type: "object",
  additionalProperties: false,
  required: ["kind", "itemId", "createdAtMs", "state", "tool"],
  properties: {
    kind: { type: "string", enum: ["tool_activity"] },
    itemId: identifierSchema,
    createdAtMs: epochMillisecondsSchema,
    state: itemStateSchema,
    tool: {
      type: "object",
      additionalProperties: false,
      required: ["name", "status", "calls"],
      properties: {
        name: { type: "string", minLength: 1, maxLength: 64 },
        status: { enum: ["running", "succeeded", "failed"] },
        calls: { type: "integer", minimum: 1 },
        detail: toolDetailSchema,
      },
    },
  },
} as const;

/** The code of a `conversation.range` the index cannot answer, as from an item it does not hold. */
export const RANGE_INVALID = "range_invalid";

/** The notice where the agent stopped: a turn ends there, whatever came between. */
export const TURN_ENDED = "turn_ended";

/** The notice right after an answer that a provider's hook held: more words follow it (ADR-0985). */
export const ANSWER_HELD = "answer_held";

/**
 * A Lervo notice is a code with parameters; the interface renders it from its catalog, or, for a
 * code it does not know, from the parameter `sentence` (`notice-sentence.ts`).
 */
export const lervoNoticeItemSchema = {
  title: "LervoNoticeItem",
  type: "object",
  additionalProperties: false,
  required: ["kind", "itemId", "createdAtMs", "state", "code", "parameters"],
  properties: {
    kind: { type: "string", enum: ["lervo_notice"] },
    itemId: identifierSchema,
    createdAtMs: epochMillisecondsSchema,
    state: { type: "string", enum: ["complete"] },
    code: codeSchema,
    parameters: parametersSchema,
  },
} as const;

export const conversationItemSchemas = [
  userMessageItemSchema,
  agentMessageItemSchema,
  toolActivityItemSchema,
  questionItemSchema,
  lervoNoticeItemSchema,
  peerMessageItemSchema,
] as const;

export const conversationItemSchema = {
  title: "ConversationItem",
  oneOf: conversationItemSchemas,
} as const;

const itemListSchema = { type: "array", maxItems: 200, items: conversationItemSchema } as const;

export const conversationRangeMessageSchema = {
  title: "ConversationRangeMessage",
  type: "object",
  additionalProperties: false,
  required: ["kind", "requestId", "sessionId", "direction", "limit"],
  properties: {
    kind: { type: "string", enum: ["conversation.range"] },
    requestId: identifierSchema,
    sessionId: identifierSchema,
    direction: { enum: ["before", "after"] },
    anchorItemId: identifierSchema,
    limit: { type: "integer", minimum: 1, maximum: 200 },
    /**
     * True for a client that knows `throughSequence`, so a running session's page names it. An
     * older client ends its connection on a page with a field it does not know, so only a client
     * that asks receives it.
     */
    withSequence: { type: "boolean" },
    /**
     * True for a client that takes a stored page only from an index its session host has brought to
     * the provider's transcript. Any other index can lack what that transcript holds, so the session
     * host answers `session_not_found` for it, as for a session that left none.
     */
    synced: { type: "boolean" },
  },
} as const;

export const conversationAppendedMessageSchema = {
  title: "ConversationAppendedMessage",
  type: "object",
  additionalProperties: false,
  required: ["kind", "sessionId", "sequence", "items"],
  properties: {
    kind: { type: "string", enum: ["conversation.appended"] },
    sessionId: identifierSchema,
    sequence: sequenceSchema,
    items: itemListSchema,
  },
} as const;

export const conversationDeltaMessageSchema = {
  title: "ConversationDeltaMessage",
  type: "object",
  additionalProperties: false,
  required: ["kind", "sessionId", "sequence", "itemId", "append"],
  properties: {
    kind: { type: "string", enum: ["conversation.delta"] },
    sessionId: identifierSchema,
    sequence: sequenceSchema,
    itemId: identifierSchema,
    append: { type: "string", minLength: 1, maxLength: 65536 },
  },
} as const;

export const conversationPageMessageSchema = {
  title: "ConversationPageMessage",
  type: "object",
  additionalProperties: false,
  required: ["kind", "requestId", "sessionId", "items", "hasEarlier", "hasLater"],
  properties: {
    kind: { type: "string", enum: ["conversation.page"] },
    requestId: identifierSchema,
    sessionId: identifierSchema,
    items: itemListSchema,
    hasEarlier: { type: "boolean" },
    hasLater: { type: "boolean" },
    /**
     * True when the session does not run and the page comes from the index it left (ADE
     * sessions, "Reopening a conversation"). The conversation can show it at once, and the
     * session must open before it streams. Absent from a running session's page.
     */
    stored: { type: "boolean" },
    /**
     * The session's newest sequence when the session host read the request: the items hold every
     * change up to it and none after it. The page is sent later than it is read, so changes on
     * either side of it can arrive first. 0 before the session's first change. Only a page whose
     * request asked `withSequence` names it; a stored page, whose session changes nothing, never
     * does.
     */
    throughSequence: { type: "integer", minimum: 0 },
  },
} as const;

export type ConversationItem = FromSchema<typeof conversationItemSchema>;
export type ConversationRangeMessage = FromSchema<typeof conversationRangeMessageSchema>;
export type ConversationAppendedMessage = FromSchema<typeof conversationAppendedMessageSchema>;
export type ConversationDeltaMessage = FromSchema<typeof conversationDeltaMessageSchema>;
export type ConversationPageMessage = FromSchema<typeof conversationPageMessageSchema>;
