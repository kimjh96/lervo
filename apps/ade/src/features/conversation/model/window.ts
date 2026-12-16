import type { ConversationItem } from "@lervo/session-host-contract";

import { shownItem } from "./delivered";

/**
 * Items the interface keeps while the conversation grows at its live end; older items beyond it stay
 * in the session host's index. While the reader stands away from the live end, every item is kept
 * until they stand there again (`ConversationWindow.readBack`): the list lays out from its end, so
 * dropping its newest items would move every row they read, and dropping the oldest drops the rows
 * they read up to.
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
   * Whether the reader stands away from the live end, from when they leave it or read an earlier
   * page until they stand at the live end again or the newest page replaces the window: the window
   * then keeps every item. Trimmed while they read, each item arriving at the live end and each
   * later page dropped the oldest rows, and a busy agent's 600 items dropped every row they read,
   * which then gave way whole (Bora, pli_dbe7f8bc). An arriving item still joins the window, which
   * tells the truth; the view decides when it shows below them. The window grows by what arrives
   * while they are away, and keeps the bound again once they return.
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
    return trim({
      items: page.items.map(shownItem),
      hasEarlier: page.hasEarlier,
      hasLater: page.hasLater,
    });
  const edge = side === "before" ? window.items[0] : window.items.at(-1);
  if (edge?.itemId !== anchor) return window;
  const { items, fresh } = replaceKnown(window.items, page.items);
  if (side === "after")
    return trim({ ...window, items: [...items, ...fresh], hasLater: page.hasLater });
  return { ...window, items: [...fresh, ...items], hasEarlier: page.hasEarlier, readBack: true };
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
  const next = atLiveEnd(window, items, page.items.slice(joined + 1).map(shownItem));
  return page.hasLater ? { ...next, hasLater: true } : next;
}

/**
 * Applies `conversation.appended`. A known item is replaced, which is how a streaming item
 * completes; a new item takes its place at the live end (`atLiveEnd`).
 */
export function applyAppended(
  window: ConversationWindow,
  incoming: readonly ConversationItem[],
): ConversationWindow {
  const { items, fresh } = replaceKnown(window.items, incoming);
  return atLiveEnd(window, items, fresh);
}

/**
 * Applies where the reader stands, as the view hears it: away from the live end (`live` false), the
 * window keeps every item (`readBack`). At the live end of a window that reaches it, it keeps the
 * bound again from the oldest items: the list lays out from its end, so rows dropped at its start
 * move none the reader sees there.
 */
export function applyReaderAtLiveEnd(
  window: ConversationWindow,
  live: boolean,
): ConversationWindow {
  if (!live) return window.readBack === true ? window : { ...window, readBack: true };
  if (window.readBack !== true || window.hasLater) return window;
  return trim({ ...window, readBack: false });
}

/**
 * The one rule for items that arrive at the live end, live or with the newest page: they join a
 * window that reaches the live end, and otherwise the window already says more exists later, so
 * they arrive with the next later page.
 */
function atLiveEnd(
  window: ConversationWindow,
  items: ConversationItem[],
  fresh: readonly ConversationItem[],
): ConversationWindow {
  if (fresh.length === 0 || window.hasLater) return { ...window, items };
  return trim({ ...window, items: [...items, ...fresh] });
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

/**
 * Keeps at most `MAX_WINDOW_ITEMS`, dropping the oldest, unless the reader stands away from the
 * live end: then the rows past the bound stand on both sides of the rows they read, and dropping
 * either moves or drops those rows.
 */
function trim(window: ConversationWindow): ConversationWindow {
  if (window.readBack === true) return window;
  const excess = window.items.length - MAX_WINDOW_ITEMS;
  if (excess <= 0) return window;
  return { ...window, items: window.items.slice(excess), hasEarlier: true };
}
