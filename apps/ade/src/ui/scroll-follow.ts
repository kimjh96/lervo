// How an open popover that hangs from text, such as an @Name pill's, meets scrolling (Lervo ADE
// rooms, "Mentions"): it moves with its text while the view scrolls by itself, as the conversation
// does when it follows an agent's streaming answer, and closes when the person scrolls or the text
// can no longer be seen.
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

/**
 * What a scrolling view sends, bubbling, after a scroll the person made: by wheel, key, or the
 * scroll bar. The conversation tells these from its own scrolls (`useFollowLatest`), so nothing
 * else guesses them from input that may scroll nothing, such as an arrow key in the reply card.
 */
export const PERSON_SCROLLED = "lervo:person-scrolled";

/** What following needs from the page, so tests drive it without a document. */
export interface FollowedText {
  /** Whether the text can still be seen: in the window, and under nothing that covers it. */
  readonly shown: () => boolean;
  /** Hangs the popover from the text where it is now. */
  readonly hang: () => void;
  readonly close: () => void;
}

/**
 * Follows `text` on `target`, the window, until the returned function stops it. Any scroll hangs
 * the popover from where the text went, or closes it once the text cannot be seen, such as when it
 * moved under the conversation's header or its reply card; a scroll the person made closes it.
 * Before 2026-12-04 every scroll closed it, so it closed while an agent's answer streamed in
 * (pli_feb23033).
 */
export function followScroll(target: EventTarget, text: FollowedText): () => void {
  const moved = () => {
    if (text.shown()) text.hang();
    else text.close();
  };
  const closed = () => text.close();
  const passive = { capture: true, passive: true } as const;
  target.addEventListener("scroll", moved, passive);
  target.addEventListener(PERSON_SCROLLED, closed, passive);
  return () => {
    target.removeEventListener("scroll", moved, { capture: true });
    target.removeEventListener(PERSON_SCROLLED, closed, { capture: true });
  };
}

/**
 * Whether `text` can be seen: what lies on top at the middle of its first line is the text, so it
 * is in the window, inside what scrolls it, and under no header or card.
 */
function visible(text: HTMLElement): boolean {
  const line = text.getClientRects()[0];
  if (line === undefined) return false;
  const top = document.elementFromPoint(line.left + line.width / 2, line.top + line.height / 2);
  return top !== null && text.contains(top);
}

/** Follows the text `text` refers to while `open`, with `hang` and `close` as they are now. */
export function useScrollFollow(
  open: boolean,
  text: RefObject<HTMLElement | null>,
  hang: (text: HTMLElement) => void,
  close: () => void,
): void {
  const latest = useRef({ hang, close });
  useLayoutEffect(() => {
    latest.current = { hang, close };
  });
  useEffect(() => {
    if (!open) return;
    return followScroll(window, {
      shown: () => text.current !== null && visible(text.current),
      hang: () => {
        if (text.current !== null) latest.current.hang(text.current);
      },
      close: () => latest.current.close(),
    });
  }, [open, text]);
}
