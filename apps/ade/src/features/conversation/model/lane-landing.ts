// Lands the newest page of a joined agent's session on its lane, as `applyLatest` and
// `moved-index.ts` do on the lead's window. The lane was cut to that page each time it was read
// again, so rows the person read left the conversation (pli_5664835e).
import type { ConversationItem, ConversationPageMessage } from "@lervo/session-host-contract";

import { beforeFailedRead } from "./failed-read";
import type { ReadPage } from "./history-reads";
import type { ReadLanePage } from "./lane-pages";
import type { MemberLanes } from "./member-lanes";
import { landingPage, withMovedPage } from "./moved-index";
import { sessionsRead } from "./sessions-read";
import { shownFrom } from "./timeline-span";
import {
  applyPage,
  applyReaderAtLiveEnd,
  type ConversationWindow,
  emptyWindow,
  followLatest,
  MAX_WINDOW_ITEMS,
  PAGE_ITEMS,
} from "./window";

/** What `landingPage` answers: the page to land, and what the lane held read again if it moved. */
type Landing = Awaited<ReturnType<typeof landingPage>> & {
  /** The page before the first item of a lane that held only what it heard live. */
  readonly start?: { readonly page: ConversationPageMessage; readonly anchor: string };
};

const holds = ({ items }: ConversationPageMessage, itemId: string): boolean =>
  items.some((item) => item.itemId === itemId);

/**
 * `newest` with the items before it back to the window's last one, as far as a window holds. A lane
 * that ends before the newest page would keep the timeline from showing what the other agents said
 * after it (`timelineSpan`), and those rows may be the ones being read. The reads grow with what the
 * session said meanwhile. When that is more than the window has room for, the page ends where the
 * room does and says that more exists later.
 */
async function reachingBack(
  read: ReadPage,
  window: ConversationWindow,
  newest: ConversationPageMessage,
): Promise<ConversationPageMessage> {
  const last = window.items.at(-1);
  const first = newest.items[0];
  if (window.hasLater || last === undefined || first === undefined) return newest;
  if (holds(newest, last.itemId)) return newest;
  const room = MAX_WINDOW_ITEMS - window.items.length;
  const between: ConversationItem[] = [];
  while (between.length < room) {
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
 * `newest` with the pages before it back to `from`, as far as a window holds. A session that joins
 * while a person reads would otherwise start the conversation at its newest page, and the rows
 * before that, which they read, would leave.
 */
async function backTo(
  read: ReadPage,
  newest: ConversationPageMessage,
  from: number,
): Promise<ConversationPageMessage> {
  let page = newest;
  for (;;) {
    const first = page.items[0];
    if (first === undefined || !page.hasEarlier || first.createdAtMs <= from) return page;
    if (page.items.length + PAGE_ITEMS > MAX_WINDOW_ITEMS) return page;
    const { items, hasEarlier } = await read("before", first.itemId);
    page = { ...page, items: [...items, ...page.items], hasEarlier };
  }
}

export class LaneLanding {
  /** The sessions whose lane holds a page of its session, so the next one goes on from it. */
  private readonly paged = new Set<string>();

  constructor(
    private readonly readPage: ReadLanePage,
    private readonly lanes: MemberLanes,
  ) {}

  /** Reads what the session's lane lands, for a person who stands at the live end or not. */
  async read(sessionId: string, live: boolean): Promise<Landing> {
    const read: ReadPage = (side, anchor) => this.readPage(sessionId, side, anchor);
    const newest = await read("latest");
    const held = beforeFailedRead(this.lanes.windowOf(sessionId) ?? emptyWindow);
    if (this.paged.has(sessionId)) return this.goingOn(read, held, newest);
    if (live) return { page: newest };
    const heard = held.items[0];
    if (heard === undefined || holds(newest, heard.itemId))
      return { page: await backTo(read, newest, shownFrom(sessionsRead())) };
    // It holds what it heard live and no page, so whether that was the beginning is not known.
    const start = { page: await read("before", heard.itemId), anchor: heard.itemId };
    return { ...(await this.goingOn(read, startingWith(held, start), newest)), start };
  }

  /** What lands on `window`, which goes on from a page of the session. */
  private async goingOn(
    read: ReadPage,
    window: ConversationWindow,
    newest: ConversationPageMessage,
  ): Promise<Landing> {
    const landing = await landingPage(read, window, newest);
    // At the live end the newest page alone is what the person follows.
    if (landing.again !== undefined || window.readBack !== true) return landing;
    return { page: await reachingBack(read, window, landing.page) };
  }

  /** The lane's `window` once `landing` landed, for a person who stands at the live end or not. */
  land(
    sessionId: string,
    window: ConversationWindow,
    { page, again, start }: Landing,
    live: boolean,
  ): ConversationWindow {
    const known = start !== undefined || this.paged.has(sessionId);
    if (page.items.length > 0) this.paged.add(sessionId);
    if (!known) return applyReaderAtLiveEnd(applyPage(emptyWindow, page, "latest"), live);
    const held = startingWith(beforeFailedRead(window), start);
    const landed =
      again === undefined ? followLatest(held, page) : withMovedPage(held, again, page);
    return applyReaderAtLiveEnd(landed, live);
  }

  /** Forgets a session the conversation no longer follows. */
  forget(sessionId: string): void {
    this.paged.delete(sessionId);
  }
}

const startingWith = (window: ConversationWindow, start: Landing["start"]): ConversationWindow =>
  start === undefined ? window : applyPage(window, start.page, "before", start.anchor);
