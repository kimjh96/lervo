import type { ConversationItem } from "@lervo/session-host-contract";

import { shownItem } from "./delivered";
import { hasRow } from "./row-begins";
import { inRowOf, isSameItem, rowIn, type WindowItem } from "./row-names";
import { unwritten } from "./shown-items";

/**
 * Items the window holds at the live end; the items beyond it stay in the session host's index.
 * What arrives at its end, live or in a later page, drops the oldest items. While the reader stands
 * away from the live end (`ConversationWindow.readBack`), what arrives stops at the bound instead,
 * and the rest waits in the index for the later page they read down to. The earlier pages they read
 * stay whole until they stand at the live end again; the window then keeps the bound from its
 * oldest items once more (`applyReaderAtLiveEnd`).
 */
export const MAX_WINDOW_ITEMS = 600;
/** Items in one page request. */
export const PAGE_ITEMS = 100;

/** A bounded, ordered slice of one conversation, and whether more exists on either side. */
export interface ConversationWindow {
  readonly items: readonly WindowItem[];
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
  /**
   * Whether the reader stands away from the live end, from when they leave it or read an earlier
   * page until they stand at the live end again or the newest page replaces the window: the window
   * then drops none of the rows they read. Trimmed while they read, each item arriving at the live
   * end dropped the oldest rows, and a busy agent's 600 items dropped every row they read, which
   * then gave way whole (Bora, pli_dbe7f8bc). An arriving item joins the window only up to the
   * bound (`MAX_WINDOW_ITEMS`), and the window then says more exists later, so it holds no more than
   * the bound however much arrives (pli_e1334151). The earlier pages they read stay whole, so the
   * window holds as much as they read back until they return to the live end.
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
  /**
   * Until when a window that says more exists later holds all its session said, when that is past
   * its last item: the time of the first item it did not take, or of the newest row shown as the
   * connection that brought its items was lost. The other sessions' rows show up to there
   * (`timelineSpan`).
   */
  readonly heldUntil?: number;
  /**
   * The whole text of each item streamed text grew, by item ID. It stands beside `items`, which
   * stay the same while an agent writes, so what is worked out from the rows (their order, their
   * speakers, the list's layout) waits for a row to arrive or change, whatever the window holds
   * (pli_06976a54). Items that arrive take it into the rows (`settled`), so it never outlives the
   * item it grew.
   */
  readonly grown?: Readonly<Record<string, string>>;
  /**
   * Whether a window that reached the live end is being attached to again, until its newest page is
   * read. The session went on meanwhile, and an attach repeats only the item still growing, so a new
   * item is not known to follow the last one here. It is not joined: it is kept as `arrivedLater`,
   * and the newest page brings it with the items before it (`applyLatest`), or the later page does
   * when that read fails (`applyAttachFailed`).
   */
  readonly attaching?: true;
  /**
   * How often the session's index moved its items under this window (`moved-index.ts`). From the
   * first time on, an item that joins gets a row name of its own (`rowIn`), because its ID may name
   * the row of a message that moved.
   */
  readonly moves?: number;
}

export const emptyWindow: ConversationWindow = { items: [], hasEarlier: false, hasLater: false };

/**
 * The window's rows with what `incoming` changes of them, and the items of it that are new. While
 * the window does not reach a live end it is attached to, a session host that started again may
 * have given an ID to another message: that one is new, and the row it would take stays.
 */
function replaceKnown(
  window: ConversationWindow,
  incoming: readonly ConversationItem[],
): { items: WindowItem[]; fresh: WindowItem[] } {
  const settles = !window.hasLater && window.attaching !== true;
  // By the few that come, not by all the window holds: an index of those was made for each arrival.
  const fresh = new Map(incoming.map((item) => [item.itemId, shownItem(item)]));
  const items = window.items.map((item) => {
    const newer = fresh.get(item.itemId);
    if (newer === undefined || !(settles || isSameItem(item, newer))) return item;
    fresh.delete(item.itemId);
    return inRowOf(item, newer);
  });
  return { items, fresh: [...fresh.values()].map((item) => rowIn(window.moves, item)) };
}

/**
 * The window with its streamed text in the items it grew. Every step that changes the rows starts
 * from it, and so does whoever keeps the window past the reply that grew.
 */
export function settled(window: ConversationWindow): ConversationWindow {
  const { grown, ...rows } = window;
  if (grown === undefined) return window;
  const items = rows.items.map((item) => {
    const text = grown[item.itemId];
    return text === undefined || !("text" in item) ? item : { ...item, text };
  });
  return { ...rows, items };
}

type Page = {
  items: readonly ConversationItem[];
  hasEarlier: boolean;
  hasLater: boolean;
  /** Given by a page that holds all its session said until it was landed (`page-reader.ts`). */
  throughSequence?: number | undefined;
};

/**
 * Applies a `conversation.page`. The newest page replaces the window. A page before or after an
 * item extends the window on that side: a later page drops the oldest items past the bound, and an
 * earlier page drops none (`beforePage`).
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
      items: page.items.map((item) => rowIn(window.moves, shownItem(item))),
      hasEarlier: page.hasEarlier,
      hasLater: page.hasLater,
      ...(window.attaching === true ? { attaching: true } : {}),
      ...(window.moves === undefined ? {} : { moves: window.moves }),
    });
  const edge = side === "before" ? window.items[0] : window.items.at(-1);
  if (edge?.itemId !== anchor) return window;
  const rows = settled(window);
  const { items, fresh } = replaceKnown(rows, page.items);
  if (side === "after") return trim(afterPage(rows, [...items, ...fresh], page));
  return beforePage(rows, [...fresh, ...items], page);
}

/**
 * Extends the window with an earlier page, which the reader reads up to (`readBack`). It drops
 * none of the window's items, so every row the reader read stays to read down to again. The window
 * keeps the bound from its oldest items again once they stand at the live end
 * (`applyReaderAtLiveEnd`).
 */
function beforePage(
  window: ConversationWindow,
  items: WindowItem[],
  page: Page,
): ConversationWindow {
  return { ...window, items, hasEarlier: page.hasEarlier, readBack: true };
}

/**
 * Extends the window with a later page. The window still says more exists later while the page
 * leaves out an item that arrived past the window's end (`arrivedLater`), which the next later page
 * brings.
 */
function afterPage(
  window: ConversationWindow,
  items: WindowItem[],
  page: Page,
): ConversationWindow {
  const { arrivedLater, ...rest } = window;
  const waiting =
    arrivedLater !== undefined && !page.items.some((item) => item.itemId === arrivedLater);
  if (!waiting) return { ...rest, items, hasLater: page.hasLater };
  return { ...rest, items, hasLater: true, arrivedLater };
}

/**
 * Marks that the window's session is being attached to again, until `applyLatest`. An empty window
 * has no row a new item could wrongly follow, and one with more later joins none anyway. One that
 * is marked already keeps until when it held all: it heard nothing since.
 */
export function applyAttaching(
  window: ConversationWindow,
  /**
   * When the newest row the conversation shows was said, if the window heard its session until the
   * connection was lost. One that fell behind on a connection that went on held less than that.
   */
  shownUntil?: number,
): ConversationWindow {
  if (window.items.length === 0 || window.hasLater || window.attaching === true) return window;
  const { heldUntil: _before, ...rest } = window;
  return {
    ...rest,
    attaching: true,
    ...(shownUntil === undefined ? {} : { heldUntil: shownUntil }),
  };
}

/**
 * Applies that the attach's newest page was not read. An item that arrived meanwhile is past a gap,
 * so the window says more exists later, and the next later page fills the gap. The window goes on
 * waiting for the newest page, which the next item asks for again.
 */
export function applyAttachFailed(window: ConversationWindow): ConversationWindow {
  if (window.attaching !== true || window.arrivedLater === undefined) return window;
  return { ...window, hasLater: true };
}

/**
 * The rows of the last visit, `recent`, shown because the conversation did not open again. What
 * arrived in `window` since is not known to follow them, so it waits as it does while attaching.
 */
export function applyRevisitFailed(
  recent: ConversationWindow,
  window: ConversationWindow,
): ConversationWindow {
  return applyAttachFailed(applyAppended(applyAttaching(recent), window.items));
}

/**
 * Applies the newest page to a window the same session already shows, as after a reconnect, a
 * resync, or a send that reopened the session. The window keeps what it holds, so the reader's
 * rows, earlier pages, and measured heights stay: known items are replaced, and a window that
 * reached the live end takes the items after its last one. When the page no longer holds that last
 * item, the items between are not known yet, so the window keeps its end and says more exists
 * later, which the next page after it fills. It says so too while the page leaves out an item that
 * arrived (`arrivedLater`). A window reading history only replaces what it knows.
 */
export function applyLatest(window: ConversationWindow, page: Page): ConversationWindow {
  const last = window.items.at(-1);
  if (last === undefined) return applyPage(window, page, "latest");
  const rows = settled(window);
  const { items } = replaceKnown(rows, page.items);
  if (rows.hasLater && rows.attaching !== true) return { ...rows, items };
  const { attaching: _read, arrivedLater, ...rest } = rows;
  const waiting =
    arrivedLater !== undefined && !page.items.some((item) => item.itemId === arrivedLater);
  const joined = page.items.findIndex((item) => item.itemId === last.itemId);
  if (joined === -1)
    return {
      ...rest,
      items,
      hasLater: rows.hasLater || waiting || page.items.length > 0,
      ...(arrivedLater === undefined ? {} : { arrivedLater }),
    };
  const after = page.items.slice(joined + 1).map((item) => rowIn(rows.moves, shownItem(item)));
  const next = atLiveEnd({ ...rest, hasLater: false }, items, after);
  if (waiting) return { ...next, hasLater: true, arrivedLater };
  return page.hasLater ? { ...next, hasLater: true } : next;
}

/**
 * Applies the newest page for whoever reads the window. A person at the live end follows it, so when
 * the session said more than a page meanwhile the window starts anew at that page. One who stands
 * away from it keeps the rows they read, and the window says that more exists later (`applyLatest`).
 * The lead's window and every joined agent's take the same one of the two: with one at its old end
 * and another at its newest page, the conversation has no time it could show whole (Orin,
 * pli_2fe1f9e7).
 */
export function followLatest(window: ConversationWindow, page: Page): ConversationWindow {
  const last = window.items.at(-1);
  const follows = window.readBack !== true && (!window.hasLater || window.attaching === true);
  const reached =
    last === undefined ||
    page.items.length === 0 ||
    page.items.some(({ itemId }) => itemId === last.itemId);
  if (!follows || reached) return applyLatest(window, page);
  const { moves, arrivedLater } = window;
  const newest = applyPage(
    moves === undefined ? emptyWindow : { ...emptyWindow, moves },
    page,
    "latest",
  );
  // A page that names its sequence holds what was heard, or starts past it. Any other can have been
  // read before an item that was heard meanwhile.
  const whole = page.throughSequence !== undefined || arrivedLater === undefined;
  if (whole || page.items.some(({ itemId }) => itemId === arrivedLater)) return newest;
  return { ...newest, hasLater: true, arrivedLater };
}

/**
 * Applies `conversation.appended`. A known item is replaced, which is how a streaming item
 * completes; a new item takes its place at the live end (`atLiveEnd`).
 */
export function applyAppended(
  window: ConversationWindow,
  incoming: readonly ConversationItem[],
): ConversationWindow {
  const rows = settled(window);
  const { items, fresh } = replaceKnown(rows, incoming);
  return atLiveEnd(rows, items, fresh);
}

/**
 * Applies where the reader stands, as the view hears it: away from the live end (`live` false), the
 * window drops none of the rows they read (`readBack`). At the live end of a window that reaches
 * it, it keeps the bound again from the oldest items: the list keeps its end in view there, so rows
 * dropped at its start move none the reader sees.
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
 * window that reaches the live end, unless they are not known to follow its last item
 * (`attaching`). A window that says more exists later gets them with the next later page. While the
 * reader is away (`readBack`), they join only up to the bound and the window then says more exists
 * later: the window drops none of the rows the reader reads, so it takes no more than it can hold.
 * The window keeps the newest item it does not take (`arrivedLater`), so a later page read before
 * it arrived cannot end the window short of it.
 */
function atLiveEnd(
  window: ConversationWindow,
  items: WindowItem[],
  fresh: readonly WindowItem[],
): ConversationWindow {
  const newest = fresh.at(-1);
  if (newest === undefined) return { ...window, items };
  if (window.hasLater || window.attaching === true)
    return { ...window, items, arrivedLater: newest.itemId };
  if (window.readBack !== true) return trim({ ...window, items: [...items, ...fresh] });
  const room = Math.max(0, MAX_WINDOW_ITEMS - items.length);
  if (fresh.length <= room) return { ...window, items: [...items, ...fresh] };
  const joined = [...items, ...fresh.slice(0, room)];
  const heldUntil = (fresh[room] ?? newest).createdAtMs;
  return { ...window, items: joined, hasLater: true, arrivedLater: newest.itemId, heldUntil };
}

/**
 * Applies streamed text to the item it extends, if the window holds it. The items stay as they
 * are; the text grows beside them (`grown`). The first words of a reply go into its item instead,
 * and so does the text that gives it its row (`hasRow`).
 */
export function applyDelta(
  window: ConversationWindow,
  itemId: string,
  text: string,
): ConversationWindow {
  // It grows an item the window did not take, whose ID may name another one here.
  if (window.attaching === true && window.arrivedLater === itemId) return window;
  // A reply that grows stands at or near the window's end.
  const at = window.items.findLastIndex((held) => held.itemId === itemId);
  const item = window.items[at];
  if (item === undefined || !("text" in item)) return window;
  const whole = (window.grown?.[itemId] ?? item.text) + text;
  if (!hasRow(window.items, at)) {
    const items = window.items.with(at, { ...item, text: whole });
    if (unwritten(item)) return { ...window, items };
    if (hasRow(items, at)) {
      const { [itemId]: _joined, ...grown } = window.grown ?? {};
      return { ...window, items, grown };
    }
  }
  return { ...window, grown: { ...window.grown, [itemId]: whole } };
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
