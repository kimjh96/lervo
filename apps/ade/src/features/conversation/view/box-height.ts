import { type RefObject, useLayoutEffect, useState } from "react";

/**
 * The height of `box`, such as the earlier page's failure line, for the virtual list to count in
 * its offsets. It is measured before the first paint, and each later height renders as an ordinary
 * update. A render forced inside the observer's delivery mounted rows the observer could watch only
 * in a later delivery, and the row a reader held moved by their estimate for that frame
 * (pli_ba4e80e1).
 */
export function useBoxHeight(box: RefObject<HTMLElement | null>): number {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return;
    const measure = () => setHeight(element.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element, { box: "border-box" });
    return () => observer.disconnect();
  }, [box]);
  return height;
}
