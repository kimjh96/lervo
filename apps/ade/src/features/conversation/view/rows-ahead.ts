import type { ConversationItem } from "@lervo/session-host-contract";
import { defaultRangeExtractor, type Range, type Virtualizer } from "@tanstack/react-virtual";

import { exactRowHeight } from "./row-height";

type List = Virtualizer<HTMLDivElement, Element>;

/** The virtualizer's row choice and row measure, which lay out rows below the reader ahead. */
interface RowsAhead {
  /**
   * The rows to render over `items`: the rows in view and their overscan, then every row after
   * them not laid out at its own height yet. Each list of items needs its own, so the virtualizer
   * asks again when the window takes items, not only when the reader's range moves.
   */
  rangeExtractor: (items: readonly ConversationItem[]) => (range: Range) => number[];
  /** Measures a row at its exact height, and notes its item as laid out. */
  measureElement: (element: Element, entry: ResizeObserverEntry | undefined, list: List) => number;
}

/**
 * Lays out each row below the reader at its own height while the reader rests, before they can
 * scroll to it (ADE motion, "Following the stream").
 *
 * The list lays out from its end, so the browser keeps the view's distance from the end: a row
 * below the view that takes its own height in place of its estimate moves every row above it, the
 * reader's too, and the view must write its scroll back. A row the list never laid out, or laid
 * out before its content changed, waited below the reader until they scrolled down to it and was
 * laid out in a frame they scrolled, and the write landed in the middle of their scroll
 * (pli_293eb314). Such a row only comes below the reader with the items the window takes while
 * they rest, a later page or the working agent's reply, so it renders with those items and is laid
 * out in that rest, where the view keeps the reader's place once.
 *
 * An item is laid out once its row is measured; an item that changes is a new object, so its row
 * is laid out again. The record holds items weakly and keeps none the window dropped.
 */
export function rowsAhead(): RowsAhead {
  const laidOut = new WeakSet<ConversationItem>();
  let shown: readonly ConversationItem[] = [];
  return {
    rangeExtractor: (items) => {
      shown = items;
      return (range) => {
        const rows = defaultRangeExtractor(range);
        for (let index = (rows.at(-1) ?? -1) + 1; index < range.count; index += 1) {
          const item = items[index];
          if (item !== undefined && !laidOut.has(item)) rows.push(index);
        }
        return rows;
      };
    },
    measureElement: (element, entry, list) => {
      const item = shown[list.indexFromElement(element)];
      if (item !== undefined) laidOut.add(item);
      return exactRowHeight(element, entry, list);
    },
  };
}
