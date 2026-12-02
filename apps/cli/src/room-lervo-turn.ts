// A turn from Lervo itself to a session's own agent (Lervo ADE rooms, "Routing"; #819), such as
// the result of the check its last turn ended without. It reads as Lervo's message and answers to
// nobody.
import type { RoomDelivery } from "./room-delivery.js";
import { lervoEnvelope } from "./room-envelope.js";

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
    text: lervoEnvelope("Coordination", input.message),
  };
}
