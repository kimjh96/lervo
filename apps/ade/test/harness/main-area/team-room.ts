// A room whose reads fail: the lead's window ends before the live end, a joined agent spoke after
// it, and the lead's oldest item is one the team sent each other, which a room's timeline leaves
// out. So the timeline neither starts nor ends at the items the lead's reads ask from. The reads are
// the conversation's own, refused as a session host that does not answer refuses them.
import type { ConversationItem } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";

import {
  readEarlier,
  readLatest,
  type ReadPage,
} from "../../../src/features/conversation/model/history-reads";
import { useRoomStore } from "../../../src/features/conversation/model/room-store";
import {
  type ConversationStoreHold,
  holdConversationStore,
} from "../../../src/features/conversation/model/store";
import { RequestFailure } from "../../../src/ports";

/** How many replies the lead's window holds: far more than a window shows. */
const REPLIES = 40;

/** The room's hold of the store, while it is shown. */
let room: ConversationStoreHold | null = null;

const refuse = () => Promise.reject(new RequestFailure("request_timeout"));

/** Reads the newest page for "Jump to latest" through `read`, but the room's, which is refused. */
export const jumpToLatest = (read: ReadPage, hold: ConversationStoreHold): Promise<boolean> =>
  room === null ? readLatest(read, hold) : readLatest(refuse, room);

const said = (itemId: string, createdAtMs: number): ConversationItem => ({
  kind: "agent_message",
  itemId,
  createdAtMs,
  state: "complete",
  text: `Reply ${itemId} names what failed.`,
});

/** Brings the room's window to the live end, as the later pages the reader reads down to do. */
export function readRoomToItsEnd(): void {
  flushSync(() => room?.set((shown) => ({ window: { ...shown.window, hasLater: false } })));
}

/** Shows the room, and refuses the read of the page before it as it opens. */
export async function showTeamRoom(): Promise<void> {
  const delivered: ConversationItem = {
    kind: "peer_message",
    itemId: "delivered",
    createdAtMs: 1,
    state: "complete",
    from: "Ben",
    text: "The logs are in the record.",
  };
  const replies = Array.from({ length: REPLIES }, (_, index) => said(`ada_${index}`, index + 2));
  const hold = holdConversationStore();
  room = hold;
  flushSync(() => {
    hold.set({
      sessionId: "ses_ada",
      window: { items: [delivered, ...replies], hasEarlier: true, hasLater: true },
      arrived: new Set(),
      grownAt: {},
    });
    useRoomStore.setState({
      leadAgentId: "agt_ada",
      members: {
        ses_ben: {
          agentId: "agt_ben",
          sessionId: "ses_ben",
          window: { items: [said("ben", REPLIES + 2)], hasEarlier: false, hasLater: false },
        },
      },
    });
  });
  await readEarlier(refuse, hold);
}
