// How a session's live page takes its place in the conversation, by what the conversation shows.
import type { ConversationItem, ConversationPageMessage } from "@lervo/session-host-contract";

import { shownItem } from "./delivered";
import type { LiveAppend } from "./live-append";
import { withMovedPage } from "./moved-index";
import type { Shown } from "./open-failure";
import { withRows } from "./row-begins";
import { FIRST_MESSAGE_ID } from "./stand-in";
import { inSavedRows, namedRows, rowOf, type WindowItem } from "./row-names";
import {
  applyLatest,
  applyPage,
  type ConversationWindow,
  emptyWindow,
  followLatest,
} from "./window";

/** The items that enter as the live page lands; undefined leaves those entering as they are. */
type Entering = Partial<Pick<LiveAppend, "arrived" | "added">>;

/** Whether `page` holds the saved item as it was, or grown since when it is the `newest` one. */
function holds(page: ConversationItem, held: WindowItem, newest: boolean): boolean {
  const { rowId: _row, ...saved } = held;
  if (JSON.stringify(page) === JSON.stringify(saved)) return true;
  return newest && page.kind === saved.kind && page.createdAtMs === saved.createdAtMs;
}

/**
 * Whether `page` holds the saved rows from its first item to their last one, each in its place.
 * The session host names an item by its place in the index, so an item that a start put between
 * the saved ones gives each later ID to another item: one shared ID says nothing, and joining such
 * a page showed messages twice and left others out (Orin, pli_fae9f1d0).
 */
function goesOnFrom(saved: readonly WindowItem[], page: readonly ConversationItem[]): boolean {
  const start = saved.findIndex(({ itemId }) => itemId === page[0]?.itemId);
  if (start === -1) return false;
  const shared = saved.slice(start);
  return shared.every((item, at) => {
    const live = page[at];
    if (live === undefined || live.itemId !== item.itemId) return false;
    return holds(shownItem(live), item, at === shared.length - 1);
  });
}

/** The window a page of the session's index opens, whose rows the live page can take over. */
export function withSavedPage(page: ConversationPageMessage): ConversationWindow {
  const window = applyPage(emptyWindow, page, "latest");
  return { ...window, items: namedRows(window.items) };
}

/**
 * The items whose rows come with the live page: those that go on from a saved row and have a row of
 * their own. A page that holds no saved row adds none: it is another part of the conversation.
 */
function rowsAdded(saved: ConversationWindow, joined: ConversationWindow): string[] {
  const had = new Set(withRows(saved.items).map(rowOf));
  const rows = withRows(joined.items);
  const first = rows.findIndex((item) => had.has(rowOf(item)));
  if (first === -1) return [];
  return rows
    .slice(first)
    .filter((item) => !had.has(rowOf(item)))
    .map(({ itemId }) => itemId);
}

/**
 * Applies the newest live page of a session to `window`, which shows `shown` of that session.
 *
 * - The stand-in for the first message stays until the session reports that message.
 * - Rows the live session sent stay, so the reader's place and earlier pages do too.
 * - Saved rows stay too, and what the page holds after them arrives when the person `watches`. The
 *   page used to take the window's place whole, and its new rows carried the ones in view up by
 *   their height in one frame (pli_064d5f30). A page that does not go on from them (`goesOnFrom`)
 *   still does, and its items stand in the rows of the saved ones they are (`inSavedRows`).
 * - When the session's index moved its items (`moved-index.ts`), `again` holds what was read of it
 *   again: the page joins that, each message in the row it had, and the others arrive.
 * - Otherwise the page is the window.
 */
export function withLivePage(
  window: ConversationWindow,
  page: ConversationPageMessage,
  shown: Shown,
  watches: boolean,
  again?: ConversationWindow,
): Entering & { readonly window: ConversationWindow } {
  if (page.items.length === 0 && window.items[0]?.itemId === FIRST_MESSAGE_ID) return { window };
  if (shown === "live" && again === undefined) return { window: followLatest(window, page) };
  const whole = applyPage(emptyWindow, page, "latest");
  if (shown === "nothing") return { window: whole };
  const joined =
    again !== undefined
      ? withMovedPage(window, again, page)
      : goesOnFrom(window.items, page.items)
        ? applyLatest(window, page)
        : { ...whole, items: inSavedRows(window.items, whole.items) };
  const added = watches ? rowsAdded(window, joined) : [];
  return { window: joined, arrived: new Set(added), added };
}
