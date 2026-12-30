// A room whose owner replies while its agents work, marked by the app's own `useQueuedSince` over
// the real stores. The lead, Ada, and the joined agent, Ben, each hold their own copy of the reply.
// A driver sets what each session's agent does, empties the room's member list and fills it again,
// as following the room's sessions anew does, and brings what each agent says.
import type { ConversationItem } from "@lervo/session-host-contract";
import { useEffect } from "react";
import { flushSync } from "react-dom";

import { appendLive } from "../../../src/features/conversation/model/live-append";
import { useRoomStore } from "../../../src/features/conversation/model/room-store";
import { useConversationStore } from "../../../src/features/conversation/model/store";
import type { QueuedSince } from "../../../src/features/conversation/model/turns";
import { useQueuedSince } from "../../../src/features/conversation/view/WorkspaceConversation/queued-since";
import { useWorkspaceStore } from "../../../src/features/workspaces";
import type { SessionStatus } from "../../../src/features/workspaces/model/types";

const LEAD = "ses_ada";
const JOINED = "ses_ben";

/** The conversation the waits belong to; one object, as the app's source is while it shows. */
const ROOM = {};

/** How long before the reply the turn it waits in began: longer than any skew of the clocks. */
const BEFORE_MS = 60_000;

/** Marks a reply sent now, by the shown conversation's hook. */
let markQueued: (() => void) | null = null;

/** Since when the shown conversation's replies wait, as `WorkspaceConversation` asks. */
export function useShownQueuedSince(): QueuedSince {
  const [since, mark] = useQueuedSince(ROOM, LEAD);
  useEffect(() => {
    markQueued = mark;
  }, [mark]);
  return since;
}

/** The last status of each of the room's sessions. */
export interface RoomStatuses {
  readonly lead: SessionStatus;
  readonly joined: SessionStatus;
}

/** Sets what the room's agents do, as the session host's status events would. */
export function setStatuses({ lead, joined }: RoomStatuses): void {
  flushSync(() => useWorkspaceStore.setState({ statuses: { [LEAD]: lead, [JOINED]: joined } }));
}

const base = (itemId: string, createdAtMs: number) =>
  ({ itemId, createdAtMs, state: "complete" }) as const;

const ownerSaid = (itemId: string, at: number, text: string): ConversationItem => ({
  ...base(itemId, at),
  kind: "user_message",
  text,
});

const agentSaid = (itemId: string, at: number, text: string): ConversationItem => ({
  ...base(itemId, at),
  kind: "agent_message",
  text,
});

const memberWith = (items: readonly ConversationItem[]) => ({
  [JOINED]: {
    agentId: "agt_ben",
    sessionId: JOINED,
    window: { items: [...items], hasEarlier: false, hasLater: false },
  },
});

/**
 * Shows a room whose agents are at `statuses`, and sends the owner's reply to its lead or to the
 * agent that joined. After a reply to the lead, the joined agent speaks, and its message reaches
 * the lead's session, before the lead says anything.
 */
export function showWaitingReply(to: "lead" | "joined", statuses: RoomStatuses): void {
  const now = Date.now();
  const ask = ownerSaid("ask", now - BEFORE_MS, "Find what failed.");
  setStatuses(statuses);
  flushSync(() => {
    useConversationStore.setState({
      sessionId: LEAD,
      window: { items: [ask], hasEarlier: false, hasLater: false },
      arrived: new Set(),
      grownAt: {},
    });
    useRoomStore.setState({ leadAgentId: "agt_ada", members: memberWith([]) });
  });
  if (markQueued === null) throw new Error("No conversation is shown to send a reply in.");
  const mark = markQueued;
  flushSync(() => mark());
  const reply = ownerSaid("reply", now + 1, "Read the logs too.");
  const said = agentSaid("ben", now + 2, "The logs are in the record.");
  const delivered: ConversationItem = {
    ...base("delivered", now + 3),
    kind: "peer_message",
    from: "Ben",
    text: "The logs are in the record.",
  };
  flushSync(() => {
    if (to === "lead") bringToLead([reply, delivered]);
    useRoomStore.setState({ members: memberWith(to === "lead" ? [said] : [reply]) });
  });
}

/** Appends items to the lead's session, as the session host's live append does. */
function bringToLead(items: readonly ConversationItem[]): void {
  for (const item of items) {
    const { window, arrived } = useConversationStore.getState();
    const next = appendLive(window, arrived, [item]);
    useConversationStore.setState({ window: next.window, arrived: next.arrived });
  }
}

/** The lead's next item arrives. */
export function leadAnswers(): void {
  flushSync(() => bringToLead([agentSaid("answer", Date.now() + 4, "I read them.")]));
}

/** The room follows its sessions anew: its member list empties, then the same members return. */
export function followRoomAnew(): void {
  const { members } = useRoomStore.getState();
  flushSync(() => useRoomStore.setState({ members: {} }));
  flushSync(() => useRoomStore.setState({ members }));
}
