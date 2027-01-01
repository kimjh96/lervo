// A conversation whose joined agent said far more than its lead: the lead's session is read whole,
// and the joined agent's comes page by page as the reader goes up, each page late.
import type { ConversationItem } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";

import { LanePages } from "../../../src/features/conversation/model/lane-pages";
import { MemberLanes } from "../../../src/features/conversation/model/member-lanes";
import { useRoomStore } from "../../../src/features/conversation/model/room-store";
import { useConversationStore } from "../../../src/features/conversation/model/store";
import { timelineReads } from "../../../src/features/conversation/model/timeline-pages";
import {
  applyPage,
  applyReaderAtLiveEnd,
  emptyWindow,
  PAGE_ITEMS,
} from "../../../src/features/conversation/model/window";

import { words } from "./conversation-items";
import { bringsEarlier } from "./earlier-pages";

const MEMBER = { agentId: "agt_member", sessionId: "ses_busy" };
/** How many items the joined agent says for each of the lead's. */
const BUSIER = 8;

const said = (itemId: string, createdAtMs: number, text: string): ConversationItem => ({
  kind: "agent_message",
  itemId,
  createdAtMs,
  state: "complete",
  text,
});
const nothing = () => undefined;
const noRead = async () => undefined;

/** Shows the newest page of `count` replies of a joined agent among the lead's, read whole. */
function showBusyAgent(count: number, lateMs: number): void {
  const history = Array.from({ length: count }, (_, at) =>
    said(`busy_${at}`, at * 2 + 1, `Busy reply ${at}. ${words(at % 5)}`),
  );
  const lead = Array.from({ length: Math.ceil(count / BUSIER) }, (_, at) =>
    said(`lead_${at}`, at * BUSIER * 2, `Lead reply ${at}.`),
  );
  const pageUntil = (end: number) => {
    const first = Math.max(0, end - PAGE_ITEMS);
    const items = history.slice(first, end);
    return { items, hasEarlier: first > 0, hasLater: false };
  };
  const lanes = new MemberLanes();
  flushSync(() => {
    useRoomStore.setState({ leadAgentId: "agt_lead", members: {}, opening: new Set() });
    useConversationStore.setState({
      sessionId: "ses_agents",
      window: { ...emptyWindow, items: lead },
      arrived: new Set(),
      grownAt: {},
    });
    const window = applyPage(emptyWindow, pageUntil(count), "latest");
    lanes.update(MEMBER, (lane) => ({ ...lane, window: applyReaderAtLiveEnd(window, false) }));
  });
  const pages = new LanePages(
    lanes,
    async (sessionId, _side, anchor) => {
      await new Promise((resolve) => setTimeout(resolve, lateMs));
      const end = history.findIndex(({ itemId }) => itemId === anchor);
      return { kind: "conversation.page", requestId: "req_page", sessionId, ...pageUntil(end) };
    },
    () => true,
    () => false,
  );
  const reads = timelineReads({
    loadEarlier: noRead,
    retryEarlier: noRead,
    loadLater: noRead,
    readerAtLiveEnd: nothing,
    showLatest: async () => true,
  });
  reads.readWith(() => ({ pages, readerAtLiveEnd: nothing }));
  bringsEarlier(() => void reads.loadEarlier());
}

/** Whether the joined agent's session is read back to its first item. */
const busyAgentWhole = (): boolean =>
  useRoomStore.getState().members[MEMBER.sessionId]?.window.hasEarlier === false;

export const joinedHistory = { showBusyAgent, busyAgentWhole };
