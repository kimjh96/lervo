import { useState } from "react";

/** What the view saw of the window's end at its last render, and the page that last moved it. */
export interface PageEnd {
  readonly last: string | undefined;
  readonly hasLater: boolean;
  /** The window's last item when a later page last moved its end; none before one did. */
  readonly page: string | undefined;
}

interface WindowEnd {
  readonly items: readonly { readonly itemId: string }[];
  readonly hasLater: boolean;
}

/** The end of `window` before any page after it has joined. */
function pageEndOf(window: WindowEnd): PageEnd {
  return { last: window.items.at(-1)?.itemId, hasLater: window.hasLater, page: undefined };
}

/**
 * Names the page that last moved the window's end. A live item joins only while the window is at
 * the live end and leaves it there (`applyAppended`), so an end that moves while the window is off
 * the live end, before or after the move, was moved by a page: a later page that brings items, the
 * last one that reaches the live end included, or an earlier page that trims the end to keep the
 * window bounded (`trim`). The name changes with each such page and never when the conversation
 * goes on at the live end.
 */
export function nextPageEnd(seen: PageEnd, window: WindowEnd): PageEnd {
  const last = window.items.at(-1)?.itemId;
  if (last === seen.last && window.hasLater === seen.hasLater) return seen;
  const paged = (seen.hasLater || window.hasLater) && last !== seen.last;
  return { last, hasLater: window.hasLater, page: paged ? last : seen.page };
}

/** The page that last moved the window's end (`nextPageEnd`), followed across renders. */
export function useLaterPage(window: WindowEnd): string | undefined {
  const [seen, setSeen] = useState(() => pageEndOf(window));
  const next = nextPageEnd(seen, window);
  if (next !== seen) setSeen(next);
  return next.page;
}
