import { type RefObject, useLayoutEffect } from "react";

/**
 * Keeps the room the list keeps below its last item for `dock` as `frame`'s `--dock-room`. It is
 * the dock's height, written by the dock's own resize observer, so the conversation's end sits on
 * the dock in the frame that grew it, as the reply's text grows it (ADE motion, rule 5; audit 15).
 * It is written to the style, not rendered: a render after the frame left the end under the card
 * for that frame. The list lays out from its top and the room follows the rows, so the room moves
 * nothing a reader above the end reads.
 */
export function useDockRoom(
  dock: RefObject<HTMLElement | null>,
  frame: RefObject<HTMLElement | null>,
): void {
  useLayoutEffect(() => {
    const box = dock.current;
    const target = frame.current;
    if (box === null || target === null) return;
    // The end room's height reads it (`Conversation.module.css`, `.endRoom`).
    const keep = () => target.style.setProperty("--dock-room", `${String(box.offsetHeight)}px`);
    keep();
    const observer = new ResizeObserver(keep);
    // The room is the border box the observer watches, as `offsetHeight` reads it.
    observer.observe(box, { box: "border-box" });
    return () => observer.disconnect();
  }, [dock, frame]);
}
