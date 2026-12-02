// The core link's room routing, built from its handlers (Lervo ADE rooms, "The core link and the
// session host"): each optional handler joins the room link only when the resident has it.
import type { CoreLinkHandlers } from "./core-link-handlers.js";
import { RoomLink } from "./room-link.js";

export function coreLinkRooms(
  handlers: CoreLinkHandlers,
  track: (task: Promise<void>) => void,
): RoomLink {
  const link = new RoomLink(
    handlers.loadRoomContext,
    track,
    handlers.pendingStarts,
    undefined,
    handlers.recordRoomEvents,
    handlers.writeConversationNote,
    handlers.roomSends,
    handlers.roomRouting === undefined || handlers.readDeliveredTurn === undefined
      ? undefined
      : {
          file: handlers.roomRouting,
          readTurn: handlers.readDeliveredTurn,
          ...(handlers.readHeldMessage === undefined ? {} : { readHeld: handlers.readHeldMessage }),
          ...(handlers.progressEvidence === undefined
            ? {}
            : { evidence: handlers.progressEvidence }),
        },
    handlers.turnChecks,
  );
  if (handlers.workLink !== undefined) link.router.textCallsNobody();
  return link;
}
