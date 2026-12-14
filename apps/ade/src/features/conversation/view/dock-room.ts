import { type RefObject, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";

/**
 * The dock's height, which follows the reply's text. It is measured before the first paint, and
 * each later height renders in the rendering update that observed it, before that frame paints: as
 * an ordinary update it came a frame late, and the space under the log followed the card behind it
 * (ADE motion, rule 5; audit 15).
 */
export function useDockHeight(dock: RefObject<HTMLDivElement | null>): number {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = dock.current;
    if (element === null) return;
    const measure = () => setHeight(element.offsetHeight);
    measure();
    const observer = new ResizeObserver(() => flushSync(measure));
    observer.observe(element);
    return () => observer.disconnect();
  }, [dock]);
  return height;
}

/**
 * The room the list keeps below its last item for the dock. At the live end it is the dock's
 * height, so the conversation's end sits on the dock as the reply's text grows it. Away from the
 * live end it stays as it was: the list lays out from its end, so room that changed below the
 * reader would move their rows, as when the dock grows by the jump to the latest that shows once
 * they leave the end.
 */
export function useDockRoom(height: number, live: boolean): number {
  const [room, setRoom] = useState(height);
  if (live && room !== height) setRoom(height);
  return live ? height : room;
}
