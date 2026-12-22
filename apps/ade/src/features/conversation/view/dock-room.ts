import { type RefObject, useLayoutEffect, useRef } from "react";

/**
 * Keeps the room the list keeps below its last item for `dock` as `frame`'s `--dock-room`. At the
 * live end it is the dock's height, written by the dock's own resize observer, so the
 * conversation's end sits on the dock in the frame that grew it, as the reply's text grows it (ADE
 * motion, rule 5; audit 15). It is written to the style, not rendered: a render forced inside the
 * observer's delivery mounted rows the observer could watch only in a later delivery, and the row a
 * reader held moved by their estimate (pli_ba4e80e1), while a render after the frame left the end
 * under the card for that frame. Away from the live end it stays as it was, so the jump
 * to the latest, which shows in the dock once they leave the end, changes no height of the list
 * they read. The first layout takes the dock's
 * height wherever the view opens.
 */
export function useDockRoom(
  dock: RefObject<HTMLElement | null>,
  frame: RefObject<HTMLElement | null>,
  live: boolean,
): void {
  // Whether the room was written once, so the first layout has it wherever the view opens.
  const written = useRef(false);
  useLayoutEffect(() => {
    const box = dock.current;
    const target = frame.current;
    if (box === null || target === null) return;
    // The last row's room reads it (`Conversation.module.css`, `.row[data-bottom]`).
    const keep = () => target.style.setProperty("--dock-room", `${String(box.offsetHeight)}px`);
    if (live || !written.current) keep();
    written.current = true;
    if (!live) return;
    const observer = new ResizeObserver(keep);
    // The room is the border box the observer watches, as `offsetHeight` reads it.
    observer.observe(box, { box: "border-box" });
    return () => observer.disconnect();
  }, [dock, frame, live]);
}
