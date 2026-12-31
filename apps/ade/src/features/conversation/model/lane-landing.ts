// Lands the newest page of a joined agent's session on its lane, as `applyLatest` and
// `moved-index.ts` do on the lead's window. The lane was cut to that page each time it was read
// again, so rows the person read left the conversation (pli_5664835e).
import type { ConversationPageMessage } from "@lervo/session-host-contract";

import { beforeFailedRead } from "./failed-read";
import type { ReadPage } from "./history-reads";
import type { ReadLanePage } from "./lane-pages";
import type { MemberLanes } from "./member-lanes";
import { withMovedPage, withPageAnew } from "./moved-index";
import { holds, landingGoingOn, type PageLanding } from "./pages-between";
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

type Landing = PageLanding & {
  /** The page before the first item of a lane that held only what it heard live. */
  readonly start?: { readonly page: ConversationPageMessage; readonly anchor: string };
};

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
    if (this.paged.has(sessionId)) return landingGoingOn(read, held, newest);
    if (live) return { page: newest };
    const heard = held.items[0];
    if (heard === undefined || holds(newest, heard.itemId))
      return { page: await backTo(read, newest, shownFrom(sessionsRead())) };
    // It holds what it heard live and no page, so whether that was the beginning is not known.
    const start = { page: await read("before", heard.itemId), anchor: heard.itemId };
    return { ...(await landingGoingOn(read, startingWith(held, start), newest)), start };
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
    if (!known) return applyReaderAtLiveEnd(withPageAnew(window, page), live);
    const held = startingWith(beforeFailedRead(window), start);
    const landed =
      again === undefined
        ? followLatest(held, page)
        : again.items.length === 0
          ? withPageAnew(held, page)
          : withMovedPage(held, again, page);
    return applyReaderAtLiveEnd(landed, live);
  }

  /** Forgets a session the conversation no longer follows. */
  forget(sessionId: string): void {
    this.paged.delete(sessionId);
  }
}

const startingWith = (window: ConversationWindow, start: Landing["start"]): ConversationWindow =>
  start === undefined ? window : applyPage(window, start.page, "before", start.anchor);
