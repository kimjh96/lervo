import { sizes } from "@lervo/design-tokens";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

/** The room between the conversation's end and the dock, the same whatever ends it. */
const ABOVE_DOCK_PX = sizes.space["20"];

/**
 * The room the list keeps below its last row for `dock`. At the live end it follows the dock's
 * height, rendered in the dock's own resize delivery, so the conversation's end sits on the dock in
 * the frame that grew it, as the reply's text grows it (ADE motion, rule 5; audit 15). Away from
 * the live end it stays as it was, so the jump to the latest, which shows in the dock once the
 * reader leaves the end, changes no height of the list they read, and no render is forced while
 * they hold a row (pli_ba4e80e1). The first layout takes the dock's height wherever the view opens.
 */
export function useDockRoom(dock: RefObject<HTMLElement | null>, live: boolean): number {
  const [room, setRoom] = useState<number>(ABOVE_DOCK_PX);
  // Whether the dock was measured once, so the first layout has it wherever the view opens.
  const measured = useRef(false);
  useLayoutEffect(() => {
    const box = dock.current;
    if (box === null) return;
    const measure = () => setRoom(box.offsetHeight + ABOVE_DOCK_PX);
    if (live || !measured.current) measure();
    measured.current = true;
    if (!live) return;
    const observer = new ResizeObserver(() => flushSync(measure));
    // The room is the border box the observer watches, as `offsetHeight` reads it.
    observer.observe(box, { box: "border-box" });
    return () => observer.disconnect();
  }, [dock, live]);
  return room;
}
