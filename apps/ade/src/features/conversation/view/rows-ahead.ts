import type { ConversationItem } from "@lervo/session-host-contract";
import { defaultRangeExtractor, type Range, type Virtualizer } from "@tanstack/react-virtual";

import { exactRowHeight } from "./row-height";
import type { RowsInView } from "./rows-in-view";

type List = Virtualizer<HTMLDivElement, Element>;

/** The virtualizer's row choice and row measure, which lay out rows below the reader ahead. */
interface RowsAhead {
  /**
   * The rows to render over `items`, counted from the conversation's end: every row below the
   * rows in view not laid out at its own height yet, the rows the browser shows in and around the
   * view, then the rows in view and their overscan. Each list of items needs its own, so the
   * virtualizer asks again when the window takes items, not only when the reader's range moves.
   */
  rangeExtractor: (items: readonly ConversationItem[]) => (range: Range) => number[];
  /** Measures a row at its exact height, notes its item as laid out, and watches it in the view. */
  measureElement: (element: Element, entry: ResizeObserverEntry | undefined, list: List) => number;
}

/**
 * Lays out each row below the reader at its own height while the reader rests, before they can
 * scroll to it, and never unmounts a row the browser shows (ADE motion, "Following the stream").
 *
 * The list lays out from its end, so the browser keeps the view's distance from the end: a row
 * below the view that takes its own height in place of its estimate moves every row above it, the
 * reader's too. A row the list never laid out, or laid out before its content changed, waited
 * below the reader until they scrolled down to it and was laid out in a frame they scrolled, which
 * moved their rows in the middle of their scroll (pli_293eb314). Such a row only comes below the
 * reader with the items the window takes while they rest, so it renders with those items and is
 * laid out in that rest.
 *
 * The reader's place is kept by the rows the browser shows: its end layout holds them for a
 * change above them, and the view for a change below them (`useKeptPlace`). The virtualizer chooses
 * its range from the view's distance as it last heard it, in its own model of the rows' heights,
 * and both lag the browser: a page that lands or drops below the reader, or rows there that take
 * their measured height, move every row's distance from the end before the next scroll event
 * brings the distance the browser kept. A range chosen in between lay as far from the reader's
 * rows as the list changed below them, and unmounted them; they mounted again at their estimates,
 * and the reader's place was lost (pli_39f42f88: 77 rows below a reader moved the range 9,727 px,
 * and a later page of 97 items moved it 19,180 px). Guessing from the model when its range could
 * be trusted missed each new order in which the browser and the virtualizer heard of a change. So
 * the range always keeps the rows the browser reports in and around the view (`RowsInView`), and
 * the browser alone decides where the reader is.
 *
 * The virtualizer counts rows from the conversation's end (`fromEndScroll`), so the rows below the
 * reader are the ones before those in view. An item is laid out once its row is measured; an item
 * that changes is a new object, so its row is laid out again. The record holds items weakly and
 * keeps none the window dropped.
 */
export function rowsAhead(inView: RowsInView): RowsAhead {
  const laidOut = new WeakSet<ConversationItem>();
  let shown: readonly ConversationItem[] = [];
  return {
    rangeExtractor: (items) => {
      shown = items;
      let indexes: ReadonlyMap<string, number> | null = null;
      return (range) => {
        const rows = defaultRangeExtractor(range);
        const chosen = new Set(rows);
        for (let index = 0; index < (rows[0] ?? range.count); index += 1) {
          const item = items[index];
          if (item !== undefined && !laidOut.has(item)) chosen.add(index);
        }
        for (const itemId of inView.ids()) {
          indexes ??= new Map(items.map((item, index) => [item.itemId, index]));
          const index = indexes.get(itemId);
          if (index !== undefined) chosen.add(index);
        }
        return [...chosen].sort((a, b) => a - b);
      };
    },
    measureElement: (element, entry, list) => {
      const item = shown[list.indexFromElement(element)];
      if (item !== undefined) {
        laidOut.add(item);
        inView.watch(element, item.itemId, list.scrollElement);
      }
      return exactRowHeight(element, entry, list);
    },
  };
}
