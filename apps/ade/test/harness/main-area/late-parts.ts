// What a conversation can learn after its rows were read: who its speakers are, and what its session
// holds that the saved page did not. `opening-still-checks.mjs` brings both late, and
// `late-names-checks.mjs` the names of a list that failed first.
import type { ConversationItem } from "@lervo/session-host-contract";

import { useAgentStore } from "../../../src/features/agents/model";
import { withLivePage } from "../../../src/features/conversation/model/live-page";
import { useRoomStore } from "../../../src/features/conversation/model/room-store";
import { openWithNames } from "../../../src/features/conversation/model/speaker-names";
import { namedRows } from "../../../src/features/conversation/model/row-names";
import { useConversationStore } from "../../../src/features/conversation/model/store";

import { held } from "./live-arrivals";

/** The project the conversation belongs to, whose agents are not listed yet. */
const PROJECT = "prj_room";
/** The agent that speaks in lane `at`; the lead's is lane 0. */
const agentAt = (at: number) => `agt_room_${at}`;

/** Waits for the project's names with the conversation just opened, as the app's room does. */
function awaitNames(): void {
  useAgentStore.setState({ projectId: null, agents: [] });
  openWithNames(PROJECT);
}

/** Ends the last try of that list with a failure, as a core that cannot be reached does. */
function failNames(): void {
  useAgentStore.setState({ projectId: PROJECT, failure: "core_unreachable" });
}

/** Brings the pages of a room at once, the lead's first; its items stay in the order they were made. */
function bringLanes(lanes: readonly (readonly ConversationItem[])[]): void {
  const [lead = [], ...joined] = lanes;
  const members = joined.map((items, at) => {
    const sessionId = `ses_room_${at + 1}`;
    const window = { items, hasEarlier: true, hasLater: false };
    return [sessionId, { agentId: agentAt(at + 1), sessionId, window }] as const;
  });
  useRoomStore.setState({
    leadAgentId: agentAt(0),
    members: Object.fromEntries(members),
    opening: new Set(),
  });
  useConversationStore.setState({
    sessionId: "ses_room",
    window: { items: namedRows(lead), hasEarlier: true, hasLater: false },
  });
}

/** Lists the project's agents, `count` of them, as the core answers for the sidebar. */
function nameLanes(count: number): void {
  const agents = Array.from({ length: count }, (_, at) => ({
    agentId: agentAt(at),
    displayName: `Agent ${at}`,
    roleId: "core-engineer",
    roleName: "Core Engineer",
    status: "active" as const,
    origin: "team" as const,
    revision: 1,
  }));
  useAgentStore.setState({ projectId: PROJECT, loaded: true, failure: null, agents });
}

/** Lands the live page of the session whose saved rows show, as its controller does. */
function resumeWith(items: ConversationItem[]): void {
  const { window, sessionId } = useConversationStore.getState();
  const page = {
    kind: "conversation.page" as const,
    requestId: "req_live",
    sessionId: sessionId ?? "ses_room",
    items,
    hasEarlier: true,
    hasLater: false,
  };
  const { added = [], ...landed } = withLivePage(window, page, "saved", true);
  held.set({ ...landed, paged: new Set(added) });
}

/** What a driver brings late. */
export const lateParts = { awaitNames, failNames, bringLanes, nameLanes, resumeWith };
