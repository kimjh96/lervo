import { type RefObject, useLayoutEffect, useState } from "react";

/**
 * How wide and tall the scroller is inside, rendered again as either changes: 0 until the scroller
 * mounts, which is before the virtualizer mounts any row.
 */
export function useViewSize(scroller: RefObject<HTMLElement | null>): {
  width: number;
  height: number;
} {
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const read = () => {
      setWidth(element.clientWidth);
      setHeight(element.clientHeight);
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [scroller]);
  return { width, height };
}
