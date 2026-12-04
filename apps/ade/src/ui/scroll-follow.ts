// How an open popover that hangs from text, such as an @Name pill's, meets scrolling (Lervo ADE
// rooms, "Mentions"): it moves with its text while the view scrolls by itself, as the conversation
// does when it follows an agent's streaming answer, and closes when the person scrolls or the text
// leaves the window.
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

/** The keys that scroll a view; the person scrolls with them. */
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown"]);

/** Where the text is, as `getBoundingClientRect` reports it. */
interface Box {
  readonly top: number;
  readonly bottom: number;
}

/** What following needs from the page, so tests drive it without a document. */
export interface FollowedText {
  /** The text's box now; null once it is gone. */
  readonly box: () => Box | null;
  /** The window's height. */
  readonly height: () => number;
  /** Hangs the popover from the text where it is now. */
  readonly hang: () => void;
  readonly close: () => void;
}

/**
 * Follows `text` on `target`, the window, until the returned function stops it. Any scroll,
 * also one inside the conversation, hangs the popover from where the text went, or closes it
 * once the text left the window; a wheel, a touch that moves, or a scrolling key closes it, since
 * the person scrolled. Before 2026-12-04 every scroll closed it, so it closed while an agent's
 * answer streamed in (pli_feb23033).
 */
export function followScroll(target: EventTarget, text: FollowedText): () => void {
  const moved = () => {
    const box = text.box();
    if (box === null || box.bottom <= 0 || box.top >= text.height()) text.close();
    else text.hang();
  };
  const scrolled = () => text.close();
  const pressed = (event: Event) => {
    if ("key" in event && typeof event.key === "string" && SCROLL_KEYS.has(event.key)) text.close();
  };
  const passive = { capture: true, passive: true } as const;
  target.addEventListener("scroll", moved, passive);
  target.addEventListener("wheel", scrolled, passive);
  target.addEventListener("touchmove", scrolled, passive);
  target.addEventListener("keydown", pressed, { capture: true });
  return () => {
    target.removeEventListener("scroll", moved, { capture: true });
    target.removeEventListener("wheel", scrolled, { capture: true });
    target.removeEventListener("touchmove", scrolled, { capture: true });
    target.removeEventListener("keydown", pressed, { capture: true });
  };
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
      box: () => text.current?.getBoundingClientRect() ?? null,
      height: () => window.innerHeight,
      hang: () => {
        if (text.current !== null) latest.current.hang(text.current);
      },
      close: () => latest.current.close(),
    });
  }, [open, text]);
}
