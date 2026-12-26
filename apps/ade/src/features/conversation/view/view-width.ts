import { type RefObject, useLayoutEffect, useState } from "react";

/**
 * How wide the scroller is inside, rendered again as it changes: 0 until the scroller mounts, which
 * is before the virtualizer mounts any row.
 */
export function useViewWidth(scroller: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const read = () => setWidth(element.clientWidth);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [scroller]);
  return width;
}
