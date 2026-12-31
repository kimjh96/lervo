import { movesItsSpace } from "@lervo/ui";
import type { VirtualItem, Virtualizer } from "@tanstack/react-virtual";
import { useReducer, useRef } from "react";
import { flushSync } from "react-dom";

import { isNewHeight, judgeChange } from "./first-height";
import { drawnFor, type DrawnRows, OVERSCAN_ROWS } from "./rows-to-mount";

type List = Virtualizer<HTMLDivElement, Element>;

/** The browser lays out in parts of a pixel this small. */
const LAYOUT_PARTS = 64;

/**
 * How tall the browser laid a row out, as its `ResizeObserver` tells it. The row's box on screen is
 * read from where it stands, so far down a list it is off by some millionths of a pixel, and each
 * was corrected as a new height once the row mounted again.
 */
export const laidOutHeight = (element: Element) =>
  Math.round(element.getBoundingClientRect().height * LAYOUT_PARTS) / LAYOUT_PARTS;

/**
 * Measures the mounted row of `index` now, also while the reader scrolls. `overWords` says whether
 * the row changed only over its words (`judgeChange`).
 */
export function measureNow(list: List, index: number, overWords: boolean): void {
  const element = list.elementsCache.get(list.options.getItemKey(index));
  if (element === undefined) return;
  judgeChange(list, overWords);
  list.resizeItem(index, laidOutHeight(element));
}

/**
 * Takes a row as it mounts, and `null` as one leaves. The virtualizer leaves a row that mounts while
 * the reader scrolls, or within 150 ms of any scroll, to the browser's word of its height. A row that
 * opens its space stands at nothing by then, and its estimate is of its whole height: the list went
 * that far down and came back (pli_8a5ecaca). So one is measured with the commit that mounts it.
 *
 * So is a row that has just `arrived` and takes its space at once: a line that waited goes in above the
 * view as a reader scrolls to the live end, and for one frame its estimate stood for its height, so
 * the last row was 23.6 px off (pli_21bb560d). A row that a scroll brings stays with the browser, which measures many in one layout.
 */
export function measureMounted(list: List, node: HTMLDivElement | null, arrived: boolean): void {
  list.measureElement(node);
  if (node === null || !(arrived || movesItsSpace(node))) return;
  list.resizeItem(list.indexFromElement(node), list.options.measureElement(node, undefined, list));
}

/**
 * Which of the list's changes are drawn in the frame that paints them, and which after it. Its
 * `options` are the virtualizer's, and none scrolls.
 *
 * The rows a scroll brings are drawn after its frame, and those mounted beyond the view stand for
 * them until then. Drawn in the scroll's event, as the virtualizer does by itself, they are part of
 * WebKit's rendering update, for which the thread that scrolls waits about half a frame: a longer one
 * left the view still for that frame, and the next made it up (pli_60caf0c9). A scroll that
 * goes past the rows drawn is drawn in its frame, or the view would paint without them. So is a
 * change that moves a row already drawn: while the wheel runs in WebKit the virtualizer holds its
 * corrections, and as it writes their sum, the rows move by as much. Drawn after that frame, they
 * went up by 468 px and came back.
 *
 * A row that grew is laid out in the frame that paints the growth, while the view stands at the live
 * end or the virtualizer scrolled for it.
 *
 * The virtualizer asks for a render in the frame of a measurement only when it scrolled for it
 * (`sync`), so that the rows move with the scroll. Between a scroll to the end and that scroll's event
 * it leaves the view to the scroll already asked for, and asks for none. A reply that grew then was
 * painted in a list still as long as before, so the rows under it came down by the growth and went
 * back up a frame later (pli_ea76bd83).
 *
 * A row that mounts at the height it had room for did not grow. The virtualizer passes nothing on for
 * it, so counted as growth it waited for the next scroll, which was then drawn in its event for no
 * change at all (pli_9ef49e03).
 */
export function useDrawnInFrame(live: boolean): {
  options: {
    useFlushSync: false;
    measureElement: (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      list: List,
    ) => number;
    onChange: (list: List, sync: boolean) => void;
  };
  /** Takes the rows the view shows and those mounted, as the list is drawn. */
  committed: (view: List["range"], rows: readonly VirtualItem[]) => void;
} {
  const [, render] = useReducer((renders: number) => renders + 1, 0);
  /** Whether the browser told of a new height that the virtualizer has not passed on yet. */
  const grew = useRef(false);
  const drawn = useRef<DrawnRows>({ view: null, starts: new Map() });
  return {
    options: {
      useFlushSync: false,
      // A row is measured as the browser lays it out, to the fraction of a pixel, so the rows not
      // mounted keep the height they had. The virtualizer's own measure rounds a row that mounts, half
      // a pixel on each of 600 rows, and answers one it knows with the height it had before.
      measureElement: (element, entry, list) => {
        const box = entry?.borderBoxSize[0];
        if (box === undefined) return laidOutHeight(element);
        if (isNewHeight(list, element, box.blockSize)) grew.current = true;
        return box.blockSize;
      },
      // Any other change can come while React commits, where it cannot be drawn at once.
      onChange: (list, sync) => {
        const grown = grew.current && (sync || live);
        grew.current = false;
        const waits =
          !sync || drawnFor(list.range, list.getVirtualItems(), drawn.current, OVERSCAN_ROWS);
        if (grown || !waits) flushSync(render);
      },
    },
    committed: (view, rows) => {
      drawn.current = { view, starts: new Map(rows.map(({ key, start }) => [key, start])) };
    },
  };
}
