// How a session's live page takes its place in the conversation, by what the conversation shows.
import type { ConversationPageMessage } from "@lervo/session-host-contract";

import { type LiveAppend, rowsBegun } from "./live-append";
import type { Shown } from "./open-failure";
import { FIRST_MESSAGE_ID } from "./stand-in";
import { applyLatest, applyPage, type ConversationWindow, emptyWindow } from "./window";

/** The items that enter as the live page lands; undefined leaves those entering as they are. */
type Entering = Partial<Pick<LiveAppend, "arrived" | "added">>;

/**
 * Applies the newest live page of a session to `window`, which shows `shown` of that session.
 *
 * - The stand-in for the first message stays until the session reports that message.
 * - Rows the live session sent stay, so the reader's place and earlier pages do too.
 * - Saved rows stay too, and what the page holds after them arrives when the person `watches`. The
 *   page used to take the window's place whole, and its new rows carried the ones in view up by
 *   their height in one frame (pli_064d5f30). A page that does not reach the last saved row still
 *   does, because nothing tells what lies between.
 * - Otherwise the page is the window.
 */
export function withLivePage(
  window: ConversationWindow,
  page: ConversationPageMessage,
  shown: Shown,
  watches: boolean,
): Entering & { readonly window: ConversationWindow } {
  if (page.items.length === 0 && window.items[0]?.itemId === FIRST_MESSAGE_ID) return { window };
  if (shown === "live") return { window: applyLatest(window, page) };
  const last = window.items.at(-1)?.itemId;
  if (shown === "nothing" || !page.items.some(({ itemId }) => itemId === last))
    return { window: applyPage(emptyWindow, page, "latest") };
  const joined = applyLatest(window, page);
  const ids = page.items.map(({ itemId }) => itemId);
  const added = watches ? rowsBegun(window, joined, ids) : [];
  return { window: joined, arrived: new Set(added), added };
}
