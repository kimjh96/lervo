import { type RefObject, useLayoutEffect, useState } from "react";

import { FULL_LIST_PX, listWidth } from "./row-estimate";

/**
 * How wide the list lies in `scroller`, for the rows it estimates from now on. It is measured before
 * the first paint, and it changes only in a view too narrow for the list's full width.
 */
export function useListWidth(scroller: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(FULL_LIST_PX);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const measure = () => setWidth(listWidth(element.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [scroller]);
  return width;
}
