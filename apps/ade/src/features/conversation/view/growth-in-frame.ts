import type { Virtualizer } from "@tanstack/react-virtual";
import { useReducer, useRef } from "react";
import { flushSync } from "react-dom";

type List = Virtualizer<HTMLDivElement, Element>;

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
      if (box === undefined) return element.getBoundingClientRect().height;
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
