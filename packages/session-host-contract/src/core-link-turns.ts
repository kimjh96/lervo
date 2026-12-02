/** The turns a core starts on its own, and what it is told of them (core link, "Turns the core starts"). */
import { roomDeliverySchema } from "./core-link-decoder-answer.js";
import { request } from "./core-link-request.js";
import { codeSchema, identifierSchema } from "./primitives.js";

/**
 * Asks the core to send, from now on, each turn to start as a `core.deliveries` message, so work
 * starts while no session writes (ADR-0700). The core first sends every turn that was never
 * reported as written. The session host sends it only to a core whose `workspace.list` advertises
 * `deliveries.watch`, once per resident process. Such a core also takes the three reports below.
 * The name joins `advertisedCoreRequestNames` with the core that answers it.
 */
export const deliveriesWatchRequestSchema = request(
  "DeliveriesWatchRequest",
  "deliveries.watch",
  {},
  [],
);

/** Reports that the turn reached the agent's provider, in this session. */
export const deliveryWrittenRequestSchema = request(
  "DeliveryWrittenRequest",
  "delivery.written",
  { deliveryId: identifierSchema, sessionId: identifierSchema },
  ["deliveryId", "sessionId"],
);

/**
 * Reports that the turn reached no provider, and why: `owner_stopped` while the owner stopped the
 * agent in this conversation, `session_ended`, `turn_refused`, or the code of a join that failed.
 */
export const deliveryReturnedRequestSchema = request(
  "DeliveryReturnedRequest",
  "delivery.returned",
  { deliveryId: identifierSchema, code: codeSchema },
  ["deliveryId", "code"],
);

/** Reports that the owner pressed Stop in this session, whether or not a turn ran. */
export const sessionStoppedRequestSchema = request(
  "SessionStoppedRequest",
  "session.stopped",
  { sessionId: identifierSchema },
  ["sessionId"],
);

/**
 * Turns to start now, sent only after `deliveries.watch`. It answers no request, so it has no
 * `id`. Each is performed once by its `deliveryId` and then reported as written or returned.
 */
export const coreDeliveriesMessageSchema = {
  title: "CoreDeliveriesMessage",
  type: "object",
  additionalProperties: false,
  required: ["kind", "deliveries"],
  properties: {
    kind: { type: "string", enum: ["core.deliveries"] },
    deliveries: { type: "array", minItems: 1, maxItems: 16, items: roomDeliverySchema },
  },
} as const;
