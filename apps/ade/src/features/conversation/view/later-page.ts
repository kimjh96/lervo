import { useState } from "react";

/** What the view saw of the window's end at its last render, and the page that last moved it. */
export interface PageEnd {
  readonly last: string | undefined;
  /** The window's last item when a page last moved its end; none before one did. */
  readonly page: string | undefined;
}

interface WindowEnd {
  readonly items: readonly { readonly itemId: string }[];
  readonly liveEnd?: string;
}

/** The end of `window` before any page has moved it. */
function pageEndOf(window: WindowEnd): PageEnd {
  return { last: window.items.at(-1)?.itemId, page: undefined };
}

/**
 * Names the page that last moved the window's end. The window names the item that last joined
 * live (`liveEnd`), so any other new end was loaded: a later page, the last one that reaches the
 * live end included, a reconnect that brings what happened while the view was away
 * (`applyLatest`), or an earlier page that trims the end to keep the window bounded. The name
 * changes with each such move and never when the conversation goes on at the live end.
 */
export function nextPageEnd(seen: PageEnd, window: WindowEnd): PageEnd {
  const last = window.items.at(-1)?.itemId;
  if (last === seen.last) return seen;
  return { last, page: last === window.liveEnd ? seen.page : last };
}

/** The page that last moved the window's end (`nextPageEnd`), followed across renders. */
export function useLaterPage(window: WindowEnd): string | undefined {
  const [seen, setSeen] = useState(() => pageEndOf(window));
  const next = nextPageEnd(seen, window);
  if (next !== seen) setSeen(next);
  return next.page;
}
