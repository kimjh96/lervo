import type { Virtualizer } from "@tanstack/react-virtual";
import { useCallback, useState } from "react";
import { flushSync } from "react-dom";

import type { RowsInView } from "./rows-to-mount";

/**
 * The place the page was told while the list reads another (`distanceScroll`), or null. Told during a
 * scroll, its rows mount before that frame paints, as the virtualizer's own do.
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
