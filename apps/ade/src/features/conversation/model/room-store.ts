import { create } from "zustand";

import type { MemberLane } from "./room";

interface RoomStore {
  /** The agent whose session leads the open conversation, or null without agents. */
  readonly leadAgentId: string | null;
  /** The sessions of the agents that joined it, by session. */
  readonly members: Readonly<Record<string, MemberLane>>;
  /**
   * The core's code when it could not route the owner's last turn to the agents it mentions; the
   * conversation's lead received the turn instead. Null once a turn routes, or for a new room.
   */
  readonly unrouted: string | null;
  /**
   * The joined agents' items that arrived while the person watched, by their room ID
   * (`<session>:<item>`), so they enter as the lead's do; each is forgotten once it has entered.
   */
  readonly arrived: ReadonlySet<string>;
  /**
   * The sessions of the agents that had joined when the conversation opened and whose first read
   * has not ended; the conversation shows once none is left (`stillOpens`).
   */
  readonly opening: ReadonlySet<string>;
}

/** The open conversation's agents beyond its lead (Lervo ADE rooms, "The ADE"). */
export const useRoomStore = create<RoomStore>(() => ({
  leadAgentId: null,
  members: {},
  unrouted: null,
  arrived: new Set(),
  opening: new Set(),
}));
