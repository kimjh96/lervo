import { create } from "zustand";

import { forgetArrivals, withoutArrivals } from "../../workspaces/model";
import type { MemberLane } from "./room";

interface RoomStore {
  /** The agent whose session leads the open conversation, or null without agents. */
  readonly leadAgentId: string | null;
  /** The sessions of the agents that joined it, by session. */
  readonly members: Readonly<Record<string, MemberLane>>;
  /**
   * The core's code, by workspace, when it could not route the owner's last turn there to the
   * agents it mentions; the conversation's lead received the turn instead. A conversation keeps
   * its code while another is open, since its first turn is routed before it opens, and loses it
   * once a turn of its own routes (`noteRouting`).
   */
  readonly unrouted: Readonly<Record<string, string>>;
  /**
   * The joined agents' items that arrived while the person watched, by their room ID
   * (`<session>:<item>`), so they enter as the lead's do; each is forgotten once it has entered.
   */
  readonly arrived: ReadonlySet<string>;
  /**
   * When the joined agents' newest streamed text reached the page, by room ID, so its pace counts
   * from its arrival and not from the frame that showed it.
   */
  readonly grownAt: Readonly<Record<string, number>>;
  /**
   * The sessions of the agents that had joined when the conversation opened and whose first read
   * has not ended; the conversation shows once none is left (`stillOpens`).
   */
  readonly opening: ReadonlySet<string>;
  /** Whether the conversation still waits for the names of who speaks in it (`openWithNames`). */
  readonly naming: boolean;
}

/**
 * The open conversation's agents beyond its lead (Lervo ADE rooms, "The ADE"), and which
 * conversations' last turns went unrouted.
 */
export const useRoomStore = create<RoomStore>(() => ({
  leadAgentId: null,
  members: {},
  unrouted: {},
  arrived: new Set(),
  grownAt: {},
  opening: new Set(),
  naming: false,
}));

/** Keeps the core's `code` for the workspace's last turn, or forgets it with null: it routed. */
export function noteRouting(workspaceId: string, code: string | null): void {
  useRoomStore.setState(({ unrouted }) => {
    const { [workspaceId]: known, ...others } = unrouted;
    if (code === null) return known === undefined ? {} : { unrouted: others };
    return { unrouted: { ...others, [workspaceId]: code } };
  });
}

/** Marks joined agents' rows, by room ID, as arriving, as the lead's are, until they have entered. */
export function arriveInRoom(ids: readonly string[]): void {
  useRoomStore.setState(({ arrived }) => ({ arrived: new Set([...arrived, ...ids]) }));
  forgetArrivals(ids, (done) =>
    useRoomStore.setState(({ arrived }) => ({ arrived: withoutArrivals(arrived, done) })),
  );
}
