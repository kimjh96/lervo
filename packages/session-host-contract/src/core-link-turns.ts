/**
 * The turns the core starts by itself and the owner's stop (ADR-0700): what the session host asks
 * for, how it says a turn went, and the one message that carries turns without an answer.
 */
import { roomDeliverySchema } from "./core-link-decoder-answer.js";
import { request } from "./core-link-request.js";
import {
  codeSchema,
  epochMillisecondsSchema,
  identifierSchema,
  parametersSchema,
} from "./primitives.js";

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
    /**
     * This session host numbers each message of the owner's (`decoder.send`'s `messageId`), so a text
     * without a number is not the owner's. Only for a core that advertises `decoder.message_id`.
     */
    messageIds: { type: "boolean" },
    /**
     * This session host reads `core.notices`; to another the core never sends one. Only for a core
     * that advertises `core.notices`.
     */
    notices: { type: "boolean" },
    /**
     * This session host reads the `work_next` line, the records a turn named as its next steps
     * (ADR-0731), so it shows no warning for that code; with `notices` only. Only for a core that
     * advertises `core.work_next`.
     */
    nextSteps: { type: "boolean" },
  },
  ["running", "unknown"],
);

/**
 * How a turn of `core.turns`, or a message of the owner's, went (ADR-0700). `written`: the session's
 * provider has it, which is also said again for a turn the session host finds already written.
 * `returned`: it reached no provider; the words of a message went back to the owner. `unknown`: the
 * session host was cut off while it wrote, and the conversation's own record does not show whether it
 * is there, so it is not sent again. `deliveryId` is the turn's, or the message's `messageId`.
 * `sessionId` is named with `written`, and always with a message; `code` is named otherwise.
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
 * The owner pressed stop in a session, whether a turn runs or not. The core answers once it is
 * saved, and from then on starts nothing for that agent in that conversation until the owner writes
 * there. The session host sends it before it asks the provider to stop, and before anything the
 * owner writes next. It keeps a stop the core did not save, and sends it again before anything else
 * on the next link.
 */
export const sessionStoppedRequestSchema = request(
  "SessionStoppedRequest",
  "session.stopped",
  { sessionId: identifierSchema },
  ["sessionId"],
);

/**
 * A turn of the session ended on a core the session host is replacing. A turn that runs across a
 * swap stays with the core that started its decoder, so only that core decodes its end; the session
 * host tells the current core, which counted the session as running from `turns.watch`. The current
 * core stops counting a turn it did not give, and gives what is due. It answers once it has. A core
 * that did not advertise `turns.ended` is not told.
 *
 * With `unread`, sent only to a core that advertised `turns.unread`, no core decoded the end: the
 * output that may have held it was lost, and the provider stayed quiet (pli_aac69cff). No turn of
 * the session runs, also none of what this core gave it, so the core judges what it still counts as
 * running as cut off, once, and keeps the session.
 */
export const turnsEndedRequestSchema = request(
  "TurnsEndedRequest",
  "turns.ended",
  { sessionId: identifierSchema, unread: { type: "boolean" } },
  ["sessionId"],
);

/**
 * The session host asked another core for its turns (pli_3c8d04bb). From the answer on, this core
 * gives no turn, neither in a `core.turns` message nor on a decoder's answer, and does not look at
 * the records for calls: what it would give the session host drops. It still judges the ends of the
 * turns it decodes, so the core asked now hears of them with `turns.ended`. The session host sends
 * it only to a core that advertised `turns.unwatch`, and at most once to each.
 */
export const turnsUnwatchRequestSchema = request("TurnsUnwatchRequest", "turns.unwatch", {}, []);

/**
 * Lines for conversations, for a session host that asked with `turns.watch`: each goes to its session
 * at once, as one a decoder's answer carries. A silent session has no answer to carry it, and a
 * stopped agent is silent.
 */
export const coreNoticesMessageSchema = {
  title: "CoreNoticesMessage",
  type: "object",
  additionalProperties: false,
  required: ["kind", "notices"],
  properties: {
    kind: { type: "string", enum: ["core.notices"] },
    notices: {
      type: "array",
      minItems: 1,
      maxItems: 16,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["sessionId", "code", "parameters", "createdAtMs"],
        properties: {
          sessionId: identifierSchema,
          code: codeSchema,
          parameters: parametersSchema,
          createdAtMs: epochMillisecondsSchema,
        },
      },
    },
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
