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
