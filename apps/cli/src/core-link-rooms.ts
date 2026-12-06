// The core link's conversations, built from its handlers (Lervo ADE rooms, "The core link and the
// session host").
import type { CoreLinkHandlers } from "./core-link-handlers.js";
import type { CoreLinkWork } from "./core-link-work.js";
import { ClaimLines } from "./claim-lines.js";
import { RoomLink } from "./room-link.js";

export function coreLinkRooms(
  handlers: CoreLinkHandlers,
  work: Pick<CoreLinkWork, "lastWorked" | "senders">,
  track: (task: Promise<void>) => void,
): RoomLink {
  return new RoomLink(
    handlers.loadRoomContext,
    track,
    handlers.turnChecks,
    (...of) => work.lastWorked(...of),
    new ClaimLines(),
    (deliveryId) => work.senders.live(deliveryId),
  );
}
