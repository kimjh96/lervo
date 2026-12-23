// A history the harness reads back page by page, each page landing late, as one read from the session
// host does.
import { flushSync } from "react-dom";

import { useConversationStore } from "../../src/features/conversation/model/store";
import { PAGE_ITEMS } from "../../src/features/conversation/model/window";

import { historyOf } from "./conversation-items";

/** Brings the page before the oldest item shown; there is none until a history is read back. */
let bringEarlier: (() => void) | null = null;

/** Asks for the page before the oldest item shown. */
export const loadEarlier = () => bringEarlier?.();

/**
 * Puts the newest `loaded` pages of `pages` pages of history in the conversation shown, each earlier
 * one landing `lateMs` after the list asks for it. Every page ends with a reply, `closing` if given.
 */
export function readBack(pages: number, lateMs: number, loaded = 1, closing?: string): void {
  const history = historyOf(pages * PAGE_ITEMS, closing);
  let first = history.length - loaded * PAGE_ITEMS;
  let reading = false;
  flushSync(() =>
    useConversationStore.setState({
      sessionId: "ses_history",
      window: { items: history.slice(first), hasEarlier: first > 0, hasLater: false },
    }),
  );
  bringEarlier = () => {
    if (reading || first === 0) return;
    reading = true;
    setTimeout(() => {
      reading = false;
      first -= PAGE_ITEMS;
      useConversationStore.setState(({ window }) => ({
        window: {
          ...window,
          items: [...history.slice(first, first + PAGE_ITEMS), ...window.items],
          hasEarlier: first > 0,
        },
      }));
    }, lateMs);
  };
}

/** Whether the window reaches the conversation's first item. */
export const readWhole = () => !useConversationStore.getState().window.hasEarlier;
