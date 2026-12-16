import type { ConversationItem } from "@lervo/session-host-contract";

import { shownItem } from "./delivered";

/**
 * Items the window keeps; the items beyond it stay in the session host's index. Past it, the window
 * drops the side the reader went away from: the newest while they read back
 * (`ConversationWindow.readBack`), the oldest otherwise. The list moves its view by the rows dropped
 * below the reader, so none they read moves.
 */
export const MAX_WINDOW_ITEMS = 600;
/** Items in one page request. */
export const PAGE_ITEMS = 100;

/** A bounded, ordered slice of one conversation, and whether more exists on either side. */
export interface ConversationWindow {
  readonly items: readonly ConversationItem[];
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
  /**
   * Whether the reader's last page was an earlier one, until a later or the newest page lands: past
   * its bound, the window then drops its newest items, and an item arriving at the live end waits for
   * the next later page. Dropping the oldest, an arriving item dropped the row a reader resting at the
   * window's start read, and they never reached the start.
   */
  readonly readBack?: boolean;
}

export const emptyWindow: ConversationWindow = { items: [], hasEarlier: false, hasLater: false };

function replaceKnown(
  items: readonly ConversationItem[],
  incoming: readonly ConversationItem[],
): { items: ConversationItem[]; fresh: ConversationItem[] } {
  const index = new Map(items.map((item, position) => [item.itemId, position]));
  const next = [...items];
  const fresh: ConversationItem[] = [];
  for (const item of incoming.map(shownItem)) {
    const position = index.get(item.itemId);
    if (position === undefined) fresh.push(item);
    else next[position] = item;
  }
  return { items: next, fresh };
}

type Page = { items: readonly ConversationItem[]; hasEarlier: boolean; hasLater: boolean };

/**
 * Applies a `conversation.page`. The newest page replaces the window. A page before or after an
 * item extends the window on that side, only while that item is still the
 * window's edge there: the window can change while the page is read, as when a jump shows the
 * newest page or the far side trims it away, and a page read from an edge the window no longer has
 * would put its items beside items they do not follow. Such a page changes nothing.
 */
export function applyPage(
  window: ConversationWindow,
  page: Page,
  side: "latest",
): ConversationWindow;
export function applyPage(
  window: ConversationWindow,
  page: Page,
  side: "before" | "after",
  anchor: string,
): ConversationWindow;
export function applyPage(
  window: ConversationWindow,
  page: Page,
  side: "latest" | "before" | "after",
  anchor?: string,
): ConversationWindow {
  if (side === "latest")
    return bound({
      items: page.items.map(shownItem),
      hasEarlier: page.hasEarlier,
      hasLater: page.hasLater,
    });
  const edge = side === "before" ? window.items[0] : window.items.at(-1);
  if (edge?.itemId !== anchor) return window;
  const { items, fresh } = replaceKnown(window.items, page.items);
  if (side === "after")
    return bound({
      ...window,
      items: [...items, ...fresh],
      hasLater: page.hasLater,
      readBack: false,
    });
  return bound({
    ...window,
    items: [...fresh, ...items],
    hasEarlier: page.hasEarlier,
    readBack: true,
  });
}

/**
 * Applies the newest page to a window the same session already shows, as after a reconnect, a
 * resync, or a send that reopened the session. The window keeps what it holds, so the reader's
 * rows, earlier pages, and measured heights stay: known items are replaced, and a window that
 * reaches the live end takes only the items after its last one. When the page no longer holds
 * that last item, the items between are not known yet, so the window keeps its end and says
 * more exists later, which the next page after it fills. A window reading history only replaces
 * what it knows.
 */
export function applyLatest(window: ConversationWindow, page: Page): ConversationWindow {
  const last = window.items.at(-1);
  if (last === undefined) return applyPage(window, page, "latest");
  const { items } = replaceKnown(window.items, page.items);
  if (window.hasLater) return { ...window, items };
  const joined = page.items.findIndex((item) => item.itemId === last.itemId);
  if (joined === -1) return { ...window, items, hasLater: page.items.length > 0 };
  return bound({
    ...window,
    items: [...items, ...page.items.slice(joined + 1).map(shownItem)],
    hasLater: page.hasLater,
  });
}

/**
 * Applies `conversation.appended`. A known item is replaced, which is how a streaming item
 * completes. A new item joins only while the window reaches the live end; otherwise the user is
 * reading history, and the item arrives with the next page.
 */
export function applyAppended(
  window: ConversationWindow,
  incoming: readonly ConversationItem[],
): ConversationWindow {
  const { items, fresh } = replaceKnown(window.items, incoming);
  if (window.hasLater || fresh.length === 0) return { ...window, items };
  return bound({ ...window, items: [...items, ...fresh] });
}

/** Applies streamed text to the item it extends, if the window holds it. */
export function applyDelta(
  window: ConversationWindow,
  itemId: string,
  text: string,
): ConversationWindow {
  const position = window.items.findIndex((item) => item.itemId === itemId);
  const item = window.items[position];
  if (item === undefined || !("text" in item)) return window;
  const items = [...window.items];
  items[position] = { ...item, text: item.text + text };
  return { ...window, items };
}

/** Keeps at most `MAX_WINDOW_ITEMS`, dropping the side the reader went away from. */
function bound(window: ConversationWindow): ConversationWindow {
  const excess = window.items.length - MAX_WINDOW_ITEMS;
  if (excess <= 0) return window;
  if (window.readBack === true)
    return { ...window, items: window.items.slice(0, MAX_WINDOW_ITEMS), hasLater: true };
  return { ...window, items: window.items.slice(excess), hasEarlier: true };
}
