// The other agents of the harness's conversation: whose pages it waits for, and what they bring.
import type { ConversationItem } from "@lervo/session-host-contract";

import { useRoomStore } from "../../src/features/conversation/model/room-store";
import { PAGE_ITEMS } from "../../src/features/conversation/model/window";

import { itemsOf, words } from "./conversation-items";

/** The agent whose session leads the conversation, once others join it. */
const LEAD = "agt_lead";
/** Another agent of the conversation, whose session the room shows with the lead's. */
const MEMBER = { agentId: "agt_member", sessionId: "ses_member" };
/** The session of the agent that joined `at`. */
const memberSession = (at: number) => `${MEMBER.sessionId}_${at}`;

/** Leads a conversation that `agents` others had joined, whose pages `joinPages` brings. */
export function awaitJoined(agents: number): void {
  const opening = new Set(Array.from({ length: agents }, (_, at) => memberSession(at)));
  useRoomStore.setState({ leadAgentId: LEAD, members: {}, opening });
}

/**
 * Brings a reply another agent of the conversation wrote `at`, which may be before the rows already
 * there: `roomView` orders every session's items by when they were made.
 */
export function join(at: number): void {
  const reply: ConversationItem = {
    kind: "agent_message",
    itemId: `item_${at}`,
    createdAtMs: at,
    state: "complete",
    text: words(1),
  };
  const lane = { ...MEMBER, window: { items: [reply], hasEarlier: false, hasLater: false } };
  useRoomStore.setState({ members: { [MEMBER.sessionId]: lane } });
}

/**
 * Brings a page of each of `agents` other agents at once, their items between those already there.
 * The lead's items then name their speaker where it changes, as in a room.
 */
export function joinPages(agents: number): void {
  const members = Array.from({ length: agents }, (_, at) => {
    const sessionId = memberSession(at);
    const items = itemsOf(PAGE_ITEMS).map((item) => ({ ...item, itemId: `${at}_${item.itemId}` }));
    const window = { items, hasEarlier: false, hasLater: false };
    return [sessionId, { agentId: `${MEMBER.agentId}_${at}`, sessionId, window }] as const;
  });
  useRoomStore.setState({
    leadAgentId: LEAD,
    members: Object.fromEntries(members),
    opening: new Set(),
  });
}
