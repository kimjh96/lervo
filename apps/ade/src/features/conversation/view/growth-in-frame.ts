import { movesItsSpace } from "@lervo/ui";
import type { Virtualizer } from "@tanstack/react-virtual";
import { useReducer, useRef } from "react";
import { flushSync } from "react-dom";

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

/** Measures the mounted row of `index` now, also while the reader scrolls. */
export function measureNow(list: List, index: number): void {
  const element = list.elementsCache.get(list.options.getItemKey(index));
  if (element !== undefined) list.resizeItem(index, laidOutHeight(element));
}

/**
 * Takes a row as it mounts, and `null` as one leaves. The virtualizer leaves a row that mounts while
 * the reader scrolls, or within 150 ms of any scroll, to the browser's word of its height. A row that
 * opens its space stands at nothing by then, and its estimate is of its whole height: the list went
 * that far down and came back (pli_8a5ecaca). So one is measured with the commit that mounts it.
 */
export function measureMounted(list: List, node: HTMLDivElement | null): void {
  list.measureElement(node);
  if (node === null || !movesItsSpace(node)) return;
  list.resizeItem(list.indexFromElement(node), list.options.measureElement(node, undefined, list));
}

/**
 * Lays the list out for a row that grew in the frame that paints the growth, while the view stands
 * at the live end. These are two of the virtualizer's options, and neither scrolls.
 *
 * The virtualizer renders in the frame of a measurement only when it scrolled for it. Between a
 * scroll to the end and that scroll's event it leaves the view to the scroll already asked for, and
 * renders later. A reply that grew then was painted in a list still as long as before, so the rows
 * under it came down by the growth and went back up a frame later (pli_ea76bd83).
 */
export function useGrowthInFrame(live: boolean): {
  measureElement: (element: Element, entry: ResizeObserverEntry | undefined, list: List) => number;
  onChange: (list: List, sync: boolean) => void;
} {
  const [, render] = useReducer((renders: number) => renders + 1, 0);
  /** Whether the browser told of a new height that the virtualizer has not passed on yet. */
  const grew = useRef(false);
  return {
    // A row is measured as the browser lays it out, to the fraction of a pixel, so the rows not
    // mounted keep the height they had. The virtualizer's own measure rounds a row that mounts, half
    // a pixel on each of 600 rows, and answers one it knows with the height it had before.
    measureElement: (element, entry, list) => {
      const box = entry?.borderBoxSize[0];
      if (box === undefined) return laidOutHeight(element);
      const key = list.options.getItemKey(list.indexFromElement(element));
      if (list.itemSizeCache.get(key) !== box.blockSize) grew.current = true;
      return box.blockSize;
    },
    // Only a height the browser told of is rendered at once: any other change can come while React
    // commits, where it cannot be.
    onChange: (_, sync) => {
      const late = grew.current && !sync;
      grew.current = false;
      if (late && live) flushSync(render);
    },
  };
}
