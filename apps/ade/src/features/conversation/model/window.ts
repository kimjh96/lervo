import type { ConversationItem } from "@lervo/session-host-contract";

import { shownItem } from "./delivered";

/**
 * Items the window holds; the items beyond it stay in the session host's index. What arrives at
 * its end, live or in a later page, drops the oldest items. While the reader stands away from the
 * live end (`ConversationWindow.readBack`), what arrives stops at the bound instead, and the rest
 * waits in the index for the later page they read down to; an earlier page they read drops the
 * newest items, which wait there the same way. The list keeps the room the dropped rows had, so
 * none of the rows they read moves (`laterRoom`).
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
   * then drops none of the rows they read. Trimmed while they read, each item arriving at the live
   * end dropped the oldest rows, and a busy agent's 600 items dropped every row they read, which
   * then gave way whole (Bora, pli_dbe7f8bc). An arriving item joins the window only up to the
   * bound (`MAX_WINDOW_ITEMS`), and an earlier page drops the newest items past it; either way the
   * window says more exists later, so it holds no more than the bound however much arrives or they
   * read back (pli_e1334151, pli_3245e595).
   */
  readonly readBack?: boolean;
  /**
   * The newest item that arrived while the window said more exists later, which it did not take: a
   * later page must bring it before the window reaches the live end. A page answers for the
   * conversation as it stood when the session host read the request, and the host sends the items
   * that arrive meanwhile at once, so they can land before the page that says nothing is later
   * (Bora, pli_e1334151).
   */
  readonly arrivedLater?: string;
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
 * item extends the window on that side, and keeps the bound from the far side: a later page drops
 * the oldest items, and an earlier page the newest (`beforePage`).
 * Each extends the window only while its item is still the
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
  if (side === "after") return trim(afterPage(window, [...items, ...fresh], page));
  return beforePage(window, [...fresh, ...items], page);
}

/**
 * Extends the window with an earlier page, which the reader reads up to (`readBack`). A reader
 * away from the live end reads far above the newest items, so past the bound the window drops
 * those and says more exists later. A reader at the live end reads the newest items, so the
 * window keeps them and drops the oldest once they stand there (`applyReaderAtLiveEnd`).
 */
function beforePage(
  window: ConversationWindow,
  items: ConversationItem[],
  page: Page,
): ConversationWindow {
  const next = { ...window, items, hasEarlier: page.hasEarlier, readBack: true };
  if (window.readBack !== true || items.length <= MAX_WINDOW_ITEMS) return next;
  return { ...next, items: items.slice(0, MAX_WINDOW_ITEMS), hasLater: true };
}

/**
 * Extends the window with a later page. The window still says more exists later while the page
 * leaves out an item that arrived past the window's end (`arrivedLater`), which the next later page
 * brings.
 */
function afterPage(
  window: ConversationWindow,
  items: ConversationItem[],
  page: Page,
): ConversationWindow {
  const { arrivedLater, ...rest } = window;
  const waiting =
    arrivedLater !== undefined && !page.items.some((item) => item.itemId === arrivedLater);
  if (!waiting) return { ...rest, items, hasLater: page.hasLater };
  return { ...rest, items, hasLater: true, arrivedLater };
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
 * window drops none of the rows they read (`readBack`). At the live end of a window that reaches it, it keeps the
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
 * they arrive with the next later page. While the reader is away (`readBack`), they join only up to
 * the bound and the window then says more exists later: the window drops none of the rows the
 * reader reads, so it takes no more than it can hold. The window keeps the newest item it does not
 * take (`arrivedLater`), so a later page read before it arrived cannot end the window short of it.
 */
function atLiveEnd(
  window: ConversationWindow,
  items: ConversationItem[],
  fresh: readonly ConversationItem[],
): ConversationWindow {
  const newest = fresh.at(-1);
  if (newest === undefined) return { ...window, items };
  if (window.hasLater) return { ...window, items, arrivedLater: newest.itemId };
  if (window.readBack !== true) return trim({ ...window, items: [...items, ...fresh] });
  const room = Math.max(0, MAX_WINDOW_ITEMS - items.length);
  if (fresh.length <= room) return { ...window, items: [...items, ...fresh] };
  const joined = [...items, ...fresh.slice(0, room)];
  return { ...window, items: joined, hasLater: true, arrivedLater: newest.itemId };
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
 * Keeps at most `MAX_WINDOW_ITEMS`, dropping the oldest. Only what the window takes at its end
 * calls it, where the oldest items stand farthest from the reader.
 */
function trim(window: ConversationWindow): ConversationWindow {
  const excess = window.items.length - MAX_WINDOW_ITEMS;
  if (excess <= 0) return window;
  return { ...window, items: window.items.slice(excess), hasEarlier: true };
}
