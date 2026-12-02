import { identifierSchema } from "./primitives.js";
import { messageIdSchema, textSchema } from "./core-link-owner-words.js";

/**
 * Asks for the whole of a message of the owner's of which nobody knows whether its agent got it, by
 * the number its `work_message_unsure` line names. The line carries its beginning only. The session
 * host asks a core that advertises `message.read`, and answers with `message.text`, or with
 * `request.failed` when the core cannot answer or keeps no such message.
 */
export const messageReadMessageSchema = {
  title: "MessageReadMessage",
  type: "object",
  additionalProperties: false,
  required: ["kind", "requestId", "messageId"],
  properties: {
    kind: { type: "string", enum: ["message.read"] },
    requestId: identifierSchema,
    messageId: messageIdSchema,
  },
} as const;

/**
 * Asks what became of a message the interface sent with `messageId`, as after a restart while the
 * reply card still held its words. The session host answers with `message.checked` once it knows:
 * a message it is still giving its agent is answered when that ends.
 */
export const messageCheckMessageSchema = {
  title: "MessageCheckMessage",
  type: "object",
  additionalProperties: false,
  required: ["kind", "requestId", "messageId"],
  properties: {
    kind: { type: "string", enum: ["message.check"] },
    requestId: identifierSchema,
    messageId: messageIdSchema,
  },
} as const;

/**
 * What became of a message, answering `message.check`. `written`: its agent has it. `returned`: it
 * reached no agent. `unknown`: the session host was cut off while it gave it. `absent`: the session
 * host never had it, or forgot it long ago.
 */
export const messageCheckedMessageSchema = {
  title: "MessageCheckedMessage",
  type: "object",
  additionalProperties: false,
  required: ["kind", "requestId", "messageId", "outcome"],
  properties: {
    kind: { type: "string", enum: ["message.checked"] },
    requestId: identifierSchema,
    messageId: messageIdSchema,
    outcome: { type: "string", enum: ["written", "returned", "unknown", "absent"] },
  },
} as const;

/** The whole of a message of the owner's, answering `message.read`. */
export const messageTextMessageSchema = {
  title: "MessageTextMessage",
  type: "object",
  additionalProperties: false,
  required: ["kind", "requestId", "messageId", "text"],
  properties: {
    kind: { type: "string", enum: ["message.text"] },
    requestId: identifierSchema,
    messageId: messageIdSchema,
    text: textSchema,
  },
} as const;
