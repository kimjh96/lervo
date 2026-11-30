// A turn from Lervo itself to a session's own agent (Lervo ADE rooms, "Routing"; #819), such as
// the result of the check its last turn ended without. It reads as Lervo's message and answers to
// nobody: no receipt waits on it.
import type { RoomDelivery } from "./room-delivery.js";
import { envelopeText } from "./room-envelope.js";

/** The sender a turn from Lervo itself names. */
export const LERVO_SENDER = "Lervo";

export function lervoTurn(input: {
  readonly deliveryId: string;
  readonly workspaceId: string;
  readonly agentId: string;
  readonly sessionId: string;
  readonly message: string;
}): RoomDelivery {
  return {
    deliveryId: input.deliveryId,
    workspaceId: input.workspaceId,
    agentId: input.agentId,
    sessionId: input.sessionId,
    text: envelopeText({
      from: LERVO_SENDER,
      role: "Coordination",
      message: input.message,
      recent: [],
      reason: "lervo",
    }),
  };
}
