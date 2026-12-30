// Whether a session's items still have the places the window knows them by. The session host names
// an item by its place in the session's index. A start that finds the index short of the provider's
// transcript puts the missing items in where they belong, which gives every later ID to another
// message. Joining such an index to the window by ID showed messages twice and left others out
// (pli_17557521).
import type { ConversationPageMessage } from "@lervo/session-host-contract";

import { failureCode } from "../../../ports";
import { shownItem } from "./delivered";
import type { ReadPage } from "./history-reads";
import { inSavedRows, isSameItem, rowIn, rowOf, type WindowItem } from "./row-names";
import { FIRST_MESSAGE_ID } from "./stand-in";
import { applyLatest, type ConversationWindow, emptyWindow, PAGE_ITEMS, settled } from "./window";

/** What the session host answers for an anchor its index does not hold. */
const NO_SUCH_ITEM = "range_invalid";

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
  const live = new Map(newest.items.map((item) => [item.itemId, item]));
  const shared = window.items.filter(({ itemId }) => live.has(itemId));
  if (shared.length === 0) return undefined;
  // The newest page holds the index's end, so a last item past it is no longer in the index there.
  if (!live.has(last.itemId) && !window.hasLater) return false;
  return shared.every((held) => {
    const item = live.get(held.itemId);
    return item !== undefined && isSameItem(held, shownItem(item));
  });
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
    if (failureCode(failure) === NO_SUCH_ITEM) return undefined;
    throw failure;
  }
}

/** Whether the index holds the window's last item at its place, for a newest page past it. */
async function endKeptPlace(read: ReadPage, window: ConversationWindow): Promise<boolean> {
  const last = window.items.at(-1);
  const before = window.items.at(-2);
  if (last === undefined) return true;
  if (before === undefined && window.hasEarlier) return false;
  const page = await pageFrom(read, "after", before?.itemId);
  const item = page?.items.find(({ itemId }) => itemId === last.itemId);
  return item !== undefined && isSameItem(last, shownItem(item));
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
