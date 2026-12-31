// How far each session of the open conversation is read: the lead's, and every joined agent's.
import { useRoomStore } from "./room-store";
import { useConversationStore } from "./store";
import type { SessionRead } from "./timeline-span";

/** A session's read, by its ID, or null for the lead's. */
export interface Read extends SessionRead {
  readonly sessionId: string | null;
}

/** Every session the open conversation shows, as far as each is read. */
export function sessionsRead(): Read[] {
  const { window } = useConversationStore.getState();
  const members = Object.values(useRoomStore.getState().members);
  return [{ sessionId: null, window }, ...members];
}
