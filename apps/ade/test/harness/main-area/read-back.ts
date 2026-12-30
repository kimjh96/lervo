// A history the harness reads back page by page, each page landing late, as one read from the session
// host does.
import { flushSync } from "react-dom";

import { useConversationStore } from "../../../src/features/conversation/model/store";
import { PAGE_ITEMS } from "../../../src/features/conversation/model/window";

import { historyOf } from "./conversation-items";
import { bringsEarlier } from "./earlier-pages";

/** How many pages the list asked for since the history was read back, and how many have come. */
let pages = { asked: 0, come: 0 };

/** Puts the page the list asked for in the conversation; null while none is on its way. */
let landing: (() => void) | null = null;

/** Lands the page the list asked for, if one is on its way. */
export const landPage = () => landing?.();

/**
 * Puts the newest `loaded` pages of `length` pages of history in the conversation shown, each earlier
 * one landing `lateMs` after the list asks for it, or by `landPage` when that is null. With a part of
 * a page loaded, the oldest page is as short as the rest of it. Every page ends with a reply,
 * `closing` if given.
 */
export function readBack(
  length: number,
  lateMs: number | null,
  loaded = 1,
  closing?: string,
): void {
  const history = historyOf(length * PAGE_ITEMS, closing);
  let first = history.length - loaded * PAGE_ITEMS;
  let reading = false;
  pages = { asked: 0, come: 0 };
  landing = null;
  flushSync(() =>
    useConversationStore.setState({
      sessionId: "ses_history",
      window: { items: history.slice(first), hasEarlier: first > 0, hasLater: false },
    }),
  );
  bringsEarlier(() => {
    if (reading || first === 0) return;
    reading = true;
    pages = { ...pages, asked: pages.asked + 1 };
    const land = () => {
      landing = null;
      reading = false;
      pages = { ...pages, come: pages.come + 1 };
      const next = first;
      first = Math.max(0, first - PAGE_ITEMS);
      useConversationStore.setState(({ window }) => ({
        window: {
          ...window,
          items: [...history.slice(first, next), ...window.items],
          hasEarlier: first > 0,
        },
      }));
    };
    landing = land;
    if (lateMs !== null) setTimeout(land, lateMs);
  });
}

/** The pages the list asked for since the history was read back, and those that have come. */
export const pagesRead = () => pages;

/** Whether the window reaches the conversation's first item. */
export const readWhole = () => !useConversationStore.getState().window.hasEarlier;
