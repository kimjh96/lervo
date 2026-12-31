// Lands the newest page of a joined agent's session on its lane, as `applyLatest` and
// `moved-index.ts` do on the lead's window. The lane was cut to that page each time it was read
// again, so rows the person read left the conversation (pli_5664835e).
import type { ConversationPageMessage } from "@lervo/session-host-contract";

import { beforeFailedRead } from "./failed-read";
import type { ReadPage } from "./history-reads";
import type { ReadLanePage } from "./lane-pages";
import type { MemberLanes } from "./member-lanes";
import { landingPage, withMovedPage } from "./moved-index";
import {
  applyLatest,
  applyPage,
  applyReaderAtLiveEnd,
  type ConversationWindow,
  emptyWindow,
  MAX_WINDOW_ITEMS,
} from "./window";

/** What `landingPage` answers: the page to land, and what the lane held read again if it moved. */
type Landing = Awaited<ReturnType<typeof landingPage>>;

/**
 * `newest` with the items before it back to the window's last one, as far as a window holds. A lane
 * that ends before the newest page would keep the timeline from showing what the other agents said
 * after it (`timelineSpan`), and those rows may be the ones being read. The reads grow with what the
 * session said meanwhile.
 */
async function reachingBack(
  read: ReadPage,
  window: ConversationWindow,
  newest: ConversationPageMessage,
): Promise<ConversationPageMessage> {
  const last = window.items.at(-1);
  const first = newest.items[0];
  if (window.hasLater || last === undefined || first === undefined) return newest;
  if (newest.items.some(({ itemId }) => itemId === last.itemId)) return newest;
  const items = [last];
  let anchor = last;
  while (items.length < MAX_WINDOW_ITEMS) {
    const page = await read("after", anchor.itemId);
    const joins = page.items.findIndex(({ itemId }) => itemId === first.itemId);
    items.push(...page.items.slice(0, joins === -1 ? undefined : joins));
    if (joins !== -1) return { ...newest, items: [...items, ...newest.items] };
    const next = page.items.at(-1);
    if (next === undefined || !page.hasLater) break;
    anchor = next;
  }
  return newest;
}

export class LaneLanding {
  /** The sessions whose lane holds a page of its session, so the next one goes on from it. */
  private readonly paged = new Set<string>();

  constructor(
    private readonly readPage: ReadLanePage,
    private readonly lanes: MemberLanes,
  ) {}

  /** Reads what the session's lane lands: its newest page. */
  async read(sessionId: string): Promise<Landing> {
    const read: ReadPage = (side, anchor) => this.readPage(sessionId, side, anchor);
    const newest = await read("latest");
    if (!this.paged.has(sessionId)) return { page: newest };
    const window = beforeFailedRead(this.lanes.windowOf(sessionId) ?? emptyWindow);
    const landing = await landingPage(read, window, newest);
    // At the live end the newest page alone is what the person follows.
    if (landing.again !== undefined || window.readBack !== true) return landing;
    return { page: await reachingBack(read, window, landing.page) };
  }

  /** The lane's `window` once `landing` landed, for a person who stands at the live end or not. */
  land(
    sessionId: string,
    window: ConversationWindow,
    { page, again }: Landing,
    live: boolean,
  ): ConversationWindow {
    const known = this.paged.has(sessionId);
    if (page.items.length > 0) this.paged.add(sessionId);
    return applyReaderAtLiveEnd(
      known
        ? joined(beforeFailedRead(window), page, again)
        : applyPage(emptyWindow, page, "latest"),
      live,
    );
  }

  /** Forgets a session the conversation no longer follows. */
  forget(sessionId: string): void {
    this.paged.delete(sessionId);
  }
}

function joined(
  window: ConversationWindow,
  page: ConversationPageMessage,
  again: ConversationWindow | undefined,
): ConversationWindow {
  if (again !== undefined) return withMovedPage(window, again, page);
  const next = applyLatest(window, page);
  // A person at the live end follows it, so a lane the page does not reach starts at that page.
  if (window.readBack === true || !next.hasLater || page.hasLater) return next;
  return applyPage(
    window.moves === undefined ? emptyWindow : { ...emptyWindow, moves: window.moves },
    page,
    "latest",
  );
}
