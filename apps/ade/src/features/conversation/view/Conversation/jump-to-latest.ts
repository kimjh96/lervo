import { type RefObject, useEffect, useEffectEvent } from "react";

import { isCommandKey } from "../../../../platform/keyboard";
import type { ShowLatest } from "../conversation-list";

/**
 * The jump to the conversation's end: it shows the latest window and follows it. It also runs
 * each time `sends` grows, since a message the person sends lands at the end, so the view goes
 * there even when they had scrolled up to read (ADE motion, "Following the stream"). The list
 * makes the jump, and has `showLatest` read the newest page when its window ends before that.
 *
 * The keys that go to the end of what scrolls make the same jump. Left to WebKit, they start a
 * scroll of its own to the end of the rows loaded, and any scroll the list writes meanwhile ends it
 * there: one row measured on the way left the reader 14,846 to 31,423 px short (pli_a3a0f8c9).
 */
export function useJumpToLatest(
  scroller: RefObject<HTMLElement | null>,
  sends: number,
  showLatest: ShowLatest,
  follow: (showLatest: ShowLatest) => void,
  /** Lets in the lines that wait, in the commit that shows the end. */
  letIn: () => void,
): () => void {
  const jump = () => {
    letIn();
    follow(showLatest);
  };
  const jumpToSent = useEffectEvent(jump);
  useEffect(() => {
    if (sends > 0) jumpToSent();
  }, [sends]);
  const pressed = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || !goesToEnd(event)) return;
    event.preventDefault();
    jump();
  });
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const listener = (event: KeyboardEvent) => pressed(event);
    element.addEventListener("keydown", listener);
    return () => element.removeEventListener("keydown", listener);
  }, [scroller]);
  return jump;
}

/** Whether a key goes to the end of what scrolls: End, or the command key with the down arrow. */
function goesToEnd(event: KeyboardEvent): boolean {
  const alone = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
  return (alone && event.key === "End") || isCommandKey(event, "arrowdown");
}
