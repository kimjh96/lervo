/**
 * The turns the core starts by itself and the owner's stop (ADR-0700): what the session host asks
 * for, how it says a turn went, and the one message that carries turns without an answer.
 */
import { roomDeliverySchema } from "./core-link-decoder-answer.js";
import { request } from "./core-link-request.js";
import { identifierSchema } from "./primitives.js";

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
