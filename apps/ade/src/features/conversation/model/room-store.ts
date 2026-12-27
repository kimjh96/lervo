import { create } from "zustand";

import type { PreparedImage } from "../../../ports";
import type { MemberLane } from "./room";

/** A first instruction that not every agent it mentions has, once the work exists. */
export interface UnreachedTurn {
  readonly text: string;
  readonly images: readonly PreparedImage[];
  /** The agents it mentions beyond the lead, in order. */
  readonly to: readonly string[];
  /** The agents that have it, the lead first. */
  readonly has: readonly string[];
  /** Why the next of them could not join. */
  readonly failure: unknown;
}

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
  /** First instructions that did not reach everyone, by workspace, until its conversation opens. */
  readonly unreached: Readonly<Record<string, UnreachedTurn>>;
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
}

/**
 * The open conversation's agents beyond its lead (Lervo ADE rooms, "The ADE"), and which
 * conversations' last turns went unrouted.
 */
export const useRoomStore = create<RoomStore>(() => ({
  leadAgentId: null,
  members: {},
  unrouted: {},
  unreached: {},
  arrived: new Set(),
  grownAt: {},
  opening: new Set(),
}));

/** Keeps the core's `code` for the workspace's last turn, or forgets it with null: it routed. */
export function noteRouting(workspaceId: string, code: string | null): void {
  useRoomStore.setState(({ unrouted }) => {
    const { [workspaceId]: known, ...others } = unrouted;
    if (code === null) return known === undefined ? {} : { unrouted: others };
    return { unrouted: { ...others, [workspaceId]: code } };
  });
}

/** Keeps a first instruction for the conversation that opens next, or forgets it once it has it. */
export function noteUnreached(workspaceId: string, turn: UnreachedTurn | null): void {
  useRoomStore.setState(({ unreached }) => {
    const { [workspaceId]: _taken, ...others } = unreached;
    return { unreached: turn === null ? others : { ...others, [workspaceId]: turn } };
  });
}
