// A conversation in which agents worked long after the owner's last message: the window holds their
// work alone, and earlier history comes page by page, each page late, as one read from the session
// host does.
import type { ConversationItem } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";

import { useConversationStore } from "../../src/features/conversation/model/store";
import { applyPage, applyReaderAtLiveEnd } from "../../src/features/conversation/model/window";

/** Brings the page before the window; there is none until a history of agents' work is shown. */
let bringEarlier: (() => void) | null = null;

/** Asks for the page before the oldest item shown. */
export const loadEarlier = (): void => bringEarlier?.();

/** Tells the window where the reader stands, as the session's controller does. */
export const standsAtLiveEnd = (live: boolean): void =>
  useConversationStore.setState(({ window }) => ({ window: applyReaderAtLiveEnd(window, live) }));

/** An agent's reply, named by its place. */
const reply = (index: number): ConversationItem => ({
  kind: "agent_message",
  itemId: `work_${index}`,
  createdAtMs: index,
  state: "complete",
  text: `Agent reply ${index} names what failed. `.repeat(1 + (index % 5)),
});

/**
 * Shows the newest `pageItems` of `count` agents' replies. The page before them lands `lateMs` after
 * the list asks for it, and so on up to the first.
 */
export function showAgentsWork(count: number, pageItems: number, lateMs: number): void {
  const history = Array.from({ length: count }, (_, index) => reply(index));
  const pageBefore = (end: number) => {
    const first = Math.max(0, end - pageItems);
    return { items: history.slice(first, end), hasEarlier: first > 0, hasLater: false };
  };
  flushSync(() =>
    useConversationStore.setState({
      sessionId: "ses_agents",
      window: pageBefore(count),
      arrived: new Set(),
      grownAt: {},
    }),
  );
  let reading = false;
  bringEarlier = () => {
    const { window } = useConversationStore.getState();
    const oldest = window.items[0]?.itemId;
    if (reading || !window.hasEarlier || oldest === undefined) return;
    const page = pageBefore(history.findIndex((item) => item.itemId === oldest));
    reading = true;
    setTimeout(() => {
      reading = false;
      useConversationStore.setState(({ window: shown }) => ({
        window: applyPage(shown, page, "before", oldest),
      }));
    }, lateMs);
  };
}
