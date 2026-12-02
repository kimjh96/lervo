// The core link's room routing, built from its handlers (Lervo ADE rooms, "The core link and the
// session host"): each optional handler joins the room link only when the resident has it, and
// event resume (ADR-0696 part 2) and the captured-commitment wake are told when a turn ends and
// deliver through the same link.
import type { CoreLinkHandlers } from "./core-link-handlers.js";
import { capturedWakeOver, type CapturedWake } from "./captured-wake.js";
import { eventResumeOver, type EventResume } from "./event-resume.js";
import { RoomLink } from "./room-link.js";

export function coreLinkRooms(
  handlers: CoreLinkHandlers,
  track: (task: Promise<void>) => void,
): RoomLink {
  let resume: EventResume | undefined;
  let captured: CapturedWake | undefined;
  const rooms = new RoomLink(
    handlers.loadRoomContext,
    track,
    handlers.pendingStarts,
    undefined,
    handlers.recordRoomEvents,
    handlers.writeConversationNote,
    handlers.pendingSends === undefined || handlers.settleSend === undefined
      ? undefined
      : {
          load: handlers.pendingSends,
          settle: handlers.settleSend,
          ...(handlers.noteOwnerTurn === undefined ? {} : { ownerSpoke: handlers.noteOwnerTurn }),
        },
    handlers.roomRouting === undefined || handlers.readDeliveredTurn === undefined
      ? undefined
      : {
          file: handlers.roomRouting,
          readTurn: handlers.readDeliveredTurn,
          ...(handlers.readHeldMessage === undefined ? {} : { readHeld: handlers.readHeldMessage }),
          ...(handlers.conversationTitle === undefined
            ? {}
            : { title: handlers.conversationTitle }),
          ...(handlers.progressEvidence === undefined
            ? {}
            : { evidence: handlers.progressEvidence }),
        },
    handlers.turnChecks,
    handlers.takeCommitmentNotices === undefined
      ? undefined
      : (agentId, workspaceId) => handlers.takeCommitmentNotices!(agentId, workspaceId),
    (sessionId) => {
      void resume?.wake(sessionId);
      void captured?.wake(sessionId);
    },
  );
  resume = eventResumeOver(rooms, handlers.eventResume);
  captured = capturedWakeOver(rooms, handlers.capturedWake);
  return rooms;
}
