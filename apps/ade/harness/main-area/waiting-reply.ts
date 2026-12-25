// A room where the owner replied while the lead worked: a joined agent speaks after the reply, and
// its message reaches the lead's session, before the lead says anything.
import type { ConversationItem } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";

import { LEAD_LANE } from "../../src/features/conversation/model/questions";
import { useRoomStore } from "../../src/features/conversation/model/room-store";
import { useConversationStore } from "../../src/features/conversation/model/store";
import { appendLive } from "../../src/features/conversation/model/live-append";
import type { QueuedSince } from "../../src/features/conversation/model/turns";

/** When the lead's turn the reply waits in began: later than any item the other scenes show. */
const QUEUED_SINCE = 1_000_000;

/** The owner replied while the lead worked and the joined agent did not. */
export const LEAD_QUEUED: QueuedSince = new Map([[LEAD_LANE, QUEUED_SINCE]]);

const base = (itemId: string, after: number) =>
  ({ itemId, createdAtMs: QUEUED_SINCE + after, state: "complete" }) as const;

/** Shows the owner's reply, and what the joined agent said and sent to the lead after it. */
export function showWaitingReply(): void {
  const ask: ConversationItem = {
    ...base("ask", -1),
    kind: "user_message",
    text: "Find what failed.",
  };
  const reply: ConversationItem = {
    ...base("reply", 1),
    kind: "user_message",
    text: "Read the logs too.",
  };
  const delivered: ConversationItem = {
    ...base("delivered", 3),
    kind: "peer_message",
    from: "Ben",
    text: "The logs are in the record.",
  };
  const said: ConversationItem = {
    ...base("ben", 2),
    kind: "agent_message",
    text: "The logs are in the record.",
  };
  flushSync(() => {
    useConversationStore.setState({
      sessionId: "ses_ada",
      window: { items: [ask, reply, delivered], hasEarlier: false, hasLater: false },
      arrived: new Set(),
      grownAt: {},
    });
    useRoomStore.setState({
      leadAgentId: "agt_ada",
      members: {
        ses_ben: {
          agentId: "agt_ben",
          sessionId: "ses_ben",
          window: { items: [said], hasEarlier: false, hasLater: false },
        },
      },
    });
  });
}

/** The lead's next item arrives. */
export function leadAnswers(): void {
  const answer: ConversationItem = {
    ...base("answer", 4),
    kind: "agent_message",
    text: "I read them.",
  };
  const { window, arrived } = useConversationStore.getState();
  const next = appendLive(window, arrived, [answer]);
  flushSync(() => useConversationStore.setState({ window: next.window, arrived: next.arrived }));
}
