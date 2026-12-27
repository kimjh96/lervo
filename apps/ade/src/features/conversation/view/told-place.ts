import type { Virtualizer } from "@tanstack/react-virtual";
import { useCallback, useState } from "react";
import { flushSync } from "react-dom";

import type { RowsInView } from "./rows-to-mount";
import { REST_PX } from "./scroll-thread";

/**
 * The place the page was told while the list reads another (`distanceScroll`), or null. Told during a
 * scroll, its rows mount before that frame paints: the view can stand at it already, far from the
 * rows that are mounted.
 */
export function useToldPlace(): [
  told: number | null,
  doubt: (told: number | null, isScrolling: boolean) => void,
] {
  const [told, setTold] = useState<number | null>(null);
  const doubt = useCallback((place: number | null, isScrolling: boolean) => {
    if (isScrolling) flushSync(() => setTold(place));
    else setTold(place);
  }, []);
  return [told, doubt];
}

/** The rows a view that stands at `place` shows. */
export function rowsInView(
  list: Virtualizer<HTMLDivElement, Element>,
  place: number | null,
): RowsInView | null {
  if (place === null) return null;
  const first = list.getVirtualItemForOffset(place);
  const last = list.getVirtualItemForOffset(place + (list.scrollRect?.height ?? 0));
  if (first === undefined || last === undefined) return null;
  return { first: first.index, last: last.index };
}

/**
 * Whether the list knows the place its element stands at. It does not between a write of its own and
 * the scroll that tells of it: the virtualizer picks the rows to mount by the place from before then,
 * and does not move that place with rows that come above. Rows that landed there took every row in
 * view out of the document, and made each anew a few milliseconds later, so a key pressed on one of
 * them was lost (pli_19f0cd41).
 */
export function knowsItsPlace(list: Virtualizer<HTMLDivElement, Element>): boolean {
  const { scrollElement, scrollOffset } = list;
  if (scrollElement === null || scrollOffset === null) return true;
  return Math.abs(scrollElement.scrollTop - scrollOffset) < REST_PX;
}
