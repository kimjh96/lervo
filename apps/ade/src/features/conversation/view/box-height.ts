import { type RefObject, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";

/**
 * The height of `box`, such as the dock, whose height follows the reply's text. It is measured
 * before the first paint, and each later height renders in the rendering update that observed it,
 * before that frame paints: as an ordinary update it came a frame late, and the space under the log
 * followed the card behind it (ADE motion, rule 5; audit 15).
 */
export function useBoxHeight(box: RefObject<HTMLElement | null>): number {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return;
    const measure = () => setHeight(element.offsetHeight);
    measure();
    const observer = new ResizeObserver(() => flushSync(measure));
    observer.observe(element);
    return () => observer.disconnect();
  }, [box]);
  return height;
}
