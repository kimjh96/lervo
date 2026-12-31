// What lands on a window that goes on from a page of its session: the newest page, and for a reader
// away from the live end the pages between, so no row they read has to leave the timeline.
import type { ConversationItem, ConversationPageMessage } from "@lervo/session-host-contract";

import type { ReadPage } from "./history-reads";
import { landingPage } from "./moved-index";
import { type ConversationWindow, MAX_WINDOW_ITEMS } from "./window";

/** What `landingPage` answers: the page to land, and what the window held read again if it moved. */
export type PageLanding = Awaited<ReturnType<typeof landingPage>>;

export const holds = ({ items }: ConversationPageMessage, itemId: string): boolean =>
  items.some((item) => item.itemId === itemId);

/**
 * `newest` with the items before it back to the window's last one, as far as a window holds. A lane
 * that ends before the newest page would keep the timeline from showing what the other agents said
 * after it (`timelineSpan`), and those rows may be the ones being read. The reads grow with what the
 * session said meanwhile, and stop once they pass `until`. When that is more than the window has room
 * for, the page ends where the room does. A page that ends short says that more exists later.
 */
async function reachingBack(
  read: ReadPage,
  window: ConversationWindow,
  newest: ConversationPageMessage,
  until: number,
): Promise<ConversationPageMessage> {
  const last = window.items.at(-1);
  const first = newest.items[0];
  if (window.hasLater || last === undefined || first === undefined) return newest;
  if (holds(newest, last.itemId)) return newest;
  if (Math.max(last.createdAtMs, window.heldUntil ?? -Infinity) >= until) return newest;
  const room = MAX_WINDOW_ITEMS - window.items.length;
  const between: ConversationItem[] = [];
  while (between.length < room && (between.at(-1)?.createdAtMs ?? -Infinity) < until) {
    const page = await read("after", (between.at(-1) ?? last).itemId);
    const joins = page.items.findIndex(({ itemId }) => itemId === first.itemId);
    between.push(...page.items.slice(0, joins === -1 ? undefined : joins));
    if (joins !== -1) return { ...newest, items: [last, ...between, ...newest.items] };
    if (page.items.length === 0 || !page.hasLater) return newest;
  }
  if (between.length === 0) return newest;
  return { ...newest, items: [last, ...between.slice(0, room)], hasLater: true };
}

/**
 * What lands on `window`, the lead's or a joined agent's. At the live end the newest page alone is
 * what the person follows. A reader away from it needs the pages up to the newest row the other
 * sessions show, `until`; without it, all that the window has room for are read.
 */
export async function landingGoingOn(
  read: ReadPage,
  window: ConversationWindow,
  newest: ConversationPageMessage,
  until = Infinity,
): Promise<PageLanding> {
  const landing = await landingPage(read, window, newest);
  if (landing.again !== undefined || window.readBack !== true) return landing;
  return { page: await reachingBack(read, window, landing.page, until) };
}
