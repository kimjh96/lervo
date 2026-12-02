// What the session host gives a decoder for a provider: a message, or the answer to a question.
import { choiceAnswersSchema } from "./choices.js";
import { request } from "./core-link-request.js";
import { sentImagesSchema } from "./image.js";
import { epochMillisecondsSchema, identifierSchema } from "./primitives.js";

/** A message, or the first turn a launch carries. */
export const textSchema = { type: "string", maxLength: 262144 } as const;

/** `msg_` and 24 hex digits, made by the app for each message of the owner's. */
export const messageIdSchema = { type: "string", pattern: "^msg_[a-f0-9]{24}$" } as const;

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
    /**
     * The number of the owner's message: given to what the owner wrote in the app, and to nothing
     * else. `turns.report` says how it went by the same number. Only for a core that advertises
     * `decoder.message_id`.
     */
    messageId: messageIdSchema,
    /**
     * When the owner pressed Send, for a message with a number: what it waited can be told. Only for
     * a core that advertises `decoder.pressed_at`.
     */
    pressedAtMs: epochMillisecondsSchema,
  },
  ["decoderId", "text"],
);

/**
 * Encodes the person's answers to a question with choices. A core that advertises
 * `decoder.questions` shows a provider's questions with choices and answers its other requests in
 * `decoder.output`'s `input`, so the session host may launch the provider to ask through its stream.
 */
export const decoderAnswerRequestSchema = request(
  "DecoderAnswerRequest",
  "decoder.answer",
  {
    decoderId: identifierSchema,
    requestId: identifierSchema,
    answers: choiceAnswersSchema,
    /** The number of the owner's answer, as `decoder.send`'s; its core keeps the question with it. */
    messageId: messageIdSchema,
  },
  ["decoderId", "requestId", "answers"],
);

/**
 * Asks for the whole of a message of the owner's that the core still keeps, as one of which nobody
 * knows whether its agent got it. Its line carries the beginning only. Answer: `core.result` with
 * `text`. Only for a core that advertises `message.read`.
 */
export const messageReadRequestSchema = request(
  "MessageReadRequest",
  "message.read",
  { messageId: messageIdSchema },
  ["messageId"],
);
