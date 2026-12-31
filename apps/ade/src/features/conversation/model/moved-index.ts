// Whether a session's items still have the places the window knows them by. The session host names
// an item by its place in the session's index. A start that finds the index short of the provider's
// transcript puts the missing items in where they belong, which gives every later ID to another
// message. Joining such an index to the window by ID showed messages twice and left others out
// (pli_17557521).
import { type ConversationPageMessage, RANGE_INVALID } from "@lervo/session-host-contract";

import { failureCode } from "../../../ports";
import { shownItem } from "./delivered";
import type { ReadPage } from "./history-reads";
import { inSavedRows, isSameItem, rowIn, rowOf, type WindowItem } from "./row-names";
import { FIRST_MESSAGE_ID } from "./stand-in";
import {
  applyLatest,
  applyPage,
  type ConversationWindow,
  emptyWindow,
  PAGE_ITEMS,
  settled,
} from "./window";

/** Whether `page` has each of `held` at its place. */
function holds(page: ConversationPageMessage, held: readonly WindowItem[]): boolean {
  const live = new Map(page.items.map((item) => [item.itemId, item]));
  return held.every((known) => {
    const item = live.get(known.itemId);
    return item !== undefined && isSameItem(known, shownItem(item));
  });
}

/**
 * Whether the window's items are still where `newest`, the session's newest page, says they are;
 * undefined when the two share no place, which only another read can tell (`endKeptPlace`). Every
 * place they share is compared: an item put in anywhere before the last of them moves that one.
 */
function keptPlaces(
  window: ConversationWindow,
  newest: ConversationPageMessage,
): boolean | undefined {
  const last = window.items.at(-1);
  if (last === undefined || newest.items.length === 0) return true;
  // The stand-in of the first message has no place in the index.
  if (last.itemId === FIRST_MESSAGE_ID) return false;
  const live = new Set(newest.items.map(({ itemId }) => itemId));
  const shared = window.items.filter(({ itemId }) => live.has(itemId));
  if (shared.length === 0) return undefined;
  // The newest page holds the index's end, so a last item past it is no longer in the index there.
  if (!live.has(last.itemId) && !window.hasLater) return false;
  return holds(newest, shared);
}

/** Reads a page, or answers undefined when the index does not hold its anchor. */
async function pageFrom(
  read: ReadPage,
  side: "before" | "after",
  anchor: string | undefined,
): Promise<ConversationPageMessage | undefined> {
  try {
    return await read(side, anchor);
  } catch (failure) {
    if (failureCode(failure) === RANGE_INVALID) return undefined;
    throw failure;
  }
}

/**
 * Whether the index holds the window's last page of items at their places, for a newest page past
 * it. The last item alone cannot tell: a neighbour of the same kind and moment may stand at its place.
 */
async function endKeptPlace(read: ReadPage, window: ConversationWindow): Promise<boolean> {
  // The page is read from the item before it, or from the session's start when the window holds that.
  const fromStart = !window.hasEarlier && window.items.length <= PAGE_ITEMS;
  const held = window.items.slice(fromStart ? 0 : 1).slice(-PAGE_ITEMS);
  if (held.length === 0) return false;
  const page = await pageFrom(read, "after", window.items.at(-held.length - 1)?.itemId);
  return page !== undefined && holds(page, held);
}

/**
 * Reads what `window` holds again from an index whose items moved, for the newest page to join. A
 * reader at the live end needs that page alone. One who stands away from it keeps their place: the
 * pages from before the window's first place on hold its items again, wherever they went.
 */
async function readMoved(read: ReadPage, window: ConversationWindow): Promise<ConversationWindow> {
  const first = window.items[0];
  if (first === undefined || (window.readBack !== true && !window.hasLater)) return emptyWindow;
  const before = window.hasEarlier ? await pageFrom(read, "before", first.itemId) : undefined;
  if (window.hasEarlier && before === undefined) return emptyWindow;
  const items: WindowItem[] = (before?.items ?? []).map(shownItem);
  // As much as the window held, and a page more on either side for what moved.
  const most = window.items.length + 2 * PAGE_ITEMS;
  let hasLater = true;
  while (hasLater && items.length < most) {
    const page = await pageFrom(read, "after", items.at(-1)?.itemId);
    if (page === undefined || page.items.length === 0) break;
    items.push(...page.items.map(shownItem));
    hasLater = page.hasLater;
  }
  const start = inRowsOf(window, items).findIndex((item) => item.rowId !== undefined);
  if (start === -1) return emptyWindow;
  const hasEarlier = start > 0 || before?.hasEarlier === true;
  return { items: items.slice(start), hasEarlier, hasLater, readBack: true };
}

/**
 * The page that lands on a window its session already showed live: `newest`, or, when the index
 * moved, a newer one with what the window held read `again`. The newer page has what the session
 * said during those reads.
 */
export async function landingPage(
  read: ReadPage,
  window: ConversationWindow,
  newest: ConversationPageMessage,
): Promise<{ readonly page: ConversationPageMessage; readonly again?: ConversationWindow }> {
  if (keptPlaces(window, newest) ?? (await endKeptPlace(read, window))) return { page: newest };
  const again = await readMoved(read, window);
  return { page: await read("latest"), again };
}

/** `items`, each with the name of the row its message has in `window`, or with none. */
function inRowsOf(window: ConversationWindow, items: readonly WindowItem[]): WindowItem[] {
  const held = settled(window).items.map((item) => ({ ...item, rowId: rowOf(item) }));
  return inSavedRows(held, items);
}

/**
 * The window over an index whose items moved: `again`, what was read of it again, with its newest
 * page. Each message keeps the row it had in `window`. The others get rows named after this move,
 * and so does every item that joins later: their IDs may name rows of messages that moved.
 */
export function withMovedPage(
  window: ConversationWindow,
  again: ConversationWindow,
  newest: ConversationPageMessage,
): ConversationWindow {
  const moves = (window.moves ?? 0) + 1;
  const joined = applyLatest(again, newest);
  return {
    ...joined,
    moves,
    items: inRowsOf(window, joined.items).map((item) =>
      item.rowId === undefined ? rowIn(moves, item) : item,
    ),
  };
}

/**
 * The window `newest`, a session's newest page, opens in place of `window`, which held the page
 * before it. Once the index has moved, each message keeps the row it had, as in `withMovedPage`.
 * When the two share no place, that is not known, and no row of the one stands for a row of the
 * other: the page's rows get names of their own, since an ID may name a row shown before.
 */
export function withPageAnew(
  window: ConversationWindow,
  newest: ConversationPageMessage,
): ConversationWindow {
  const kept = keptPlaces(window, newest);
  if (kept === undefined)
    return applyPage({ ...emptyWindow, moves: (window.moves ?? 0) + 1 }, newest, "latest");
  return kept && window.moves === undefined
    ? applyPage(emptyWindow, newest, "latest")
    : withMovedPage(window, emptyWindow, newest);
}
