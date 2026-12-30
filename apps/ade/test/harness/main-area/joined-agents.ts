// The other agents of the harness's conversation: whose pages it waits for, and what they bring.
import type { AgentSummary, ConversationItem } from "@lervo/session-host-contract";

import { useAgentStore } from "../../../src/features/agents/model";
import { useRoomStore } from "../../../src/features/conversation/model/room-store";
import { PAGE_ITEMS } from "../../../src/features/conversation/model/window";
import { forgetArrivals, withoutArrivals } from "../../../src/features/workspaces/model";

import { itemsOf, words } from "./conversation-items";

/** The agent whose session leads the conversation, once others join it. */
const LEAD = "agt_lead";
/** Another agent of the conversation, whose session the room shows with the lead's. */
const MEMBER = { agentId: "agt_member", sessionId: "ses_member" };
/** The project's agents, by whose names the conversation tells its speakers apart. */
const AGENTS: AgentSummary[] = [
  [LEAD, "Ada"],
  [MEMBER.agentId, "Ben"],
].map(([agentId = "", displayName = ""]) => ({
  agentId,
  displayName,
  roleId: "core-engineer",
  roleName: "Core Engineer",
  status: "active",
  origin: "team",
  revision: 1,
}));
/** The session of the agent that joined `at`. */
const memberSession = (at: number) => `${MEMBER.sessionId}_${at}`;

/** Leads a conversation that `agents` others had joined, whose pages `joinPages` brings. */
export function awaitJoined(agents: number): void {
  const opening = new Set(Array.from({ length: agents }, (_, at) => memberSession(at)));
  useRoomStore.setState({ leadAgentId: LEAD, members: {}, opening });
}

/** Lists the project's agents, so a row names its speaker where the speaker changes. */
function nameAgents(): void {
  useRoomStore.setState({ leadAgentId: LEAD });
  useAgentStore.setState({ agents: AGENTS });
}

/**
 * Brings a reply another agent of the conversation wrote `at`, which may be before the rows already
 * there: `roomView` orders every session's items by when they were made. It joins what that agent
 * wrote before, and `watched` marks its row as arriving until it has entered, as the app does for a
 * session it watches.
 */
function join(at: number, watched = false): void {
  const reply: ConversationItem = {
    kind: "agent_message",
    itemId: `item_${at}`,
    createdAtMs: at,
    state: "complete",
    text: words(1),
  };
  const arriving = watched ? [`${MEMBER.sessionId}:${reply.itemId}`] : [];
  useRoomStore.setState(({ members, arrived }) => {
    const items = [...(members[MEMBER.sessionId]?.window.items ?? []), reply];
    const lane = { ...MEMBER, window: { items, hasEarlier: false, hasLater: false } };
    return { members: { [MEMBER.sessionId]: lane }, arrived: new Set([...arrived, ...arriving]) };
  });
  forgetArrivals(arriving, (done) =>
    useRoomStore.setState(({ arrived }) => ({ arrived: withoutArrivals(arrived, done) })),
  );
}

/**
 * Brings a page of each of `agents` other agents at once, their items between those already there.
 * The lead's items then name their speaker where it changes, as in a room.
 */
function joinPages(agents: number): void {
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

/** What a driver does with the conversation's other agents. */
export const joinedAgents = { join, joinPages, nameAgents };
