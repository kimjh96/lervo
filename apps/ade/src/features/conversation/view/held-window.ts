import type { ConversationItem } from "@lervo/session-host-contract";
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { atLiveEnd } from "./live-end";
import { readerInput } from "./reader-input";

/** How long after its last scroll event the reader's scroll counts as at rest. */
const REST_MS = 150;

interface ShownWindow {
  readonly items: readonly ConversationItem[];
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
}

/**
 * What the list shows of `current` while the reader scrolls away from the live end: the items an
 * earlier page adds before the first item it shows, then every item it shows as it showed them,
 * including any the window dropped from its start, and everything else as it showed it, such as
 * whether the agent still works on the last turn. A `current` that shares no item with what the
 * list shows is another place in the conversation, as after a jump, and is shown as it is.
 */
export function heldWindow<Window extends ShownWindow>(shown: Window, current: Window): Window {
  const ids = new Set(shown.items.map((item) => item.itemId));
  const at = current.items.findIndex((item) => ids.has(item.itemId));
  if (at === -1) return current;
  if (at === 0 && current.hasEarlier === shown.hasEarlier) return shown;
  return {
    ...shown,
    items: [...current.items.slice(0, at), ...shown.items],
    hasEarlier: current.hasEarlier,
  };
}

/**
 * The window the list shows (ADE motion, "Following the stream"). The list lays out from its end,
 * so the browser keeps the reader's place when anything changes above them, but nothing it does
 * keeps their place when the list changes below them: the reply an agent streams at the live end,
 * the items it adds there, the line that closes the agent's turn when it stops, and the newest page
 * dropped when an earlier one passes the window's bound. Each of those needs a scroll write, and a write made while the platform scrolls the list
 * on its own thread lands a frame late or over the reader's next step (pli_40fa7ee0,
 * pli_293eb314). So while the reader scrolls, the list takes only the earlier items a page adds
 * above what it shows; the rest waits until the scroll rests, and lands in one layout with one
 * write that no scroll is moving against.
 *
 * The reader's scroll starts with their input, not with the scroll event the browser sends a frame
 * later: a reply that grew in that frame was taken as the list followed the live end, and either
 * grew below the reader or pulled them back to the end (pli_293eb314). So their input holds what
 * the list last showed, at once.
 */
export function useHeldWindow<Window extends ShownWindow>(
  current: Window,
  scroller: RefObject<HTMLDivElement | null>,
): Window {
  // What the list showed last, which the reader's input holds.
  const shown = useRef(current);
  const [held, setHeld] = useState<Window | null>(null);
  useReaderScroll(scroller, shown, setHeld);
  const next = held === null ? current : heldWindow(held, current);
  if (held !== null && next !== held) setHeld(next);
  useLayoutEffect(() => {
    shown.current = next;
  });
  return next;
}

/**
 * Holds what the list showed while the reader scrolls: from their own input, a wheel, including a
 * trackpad's momentum, a scroll key, or a press on the scroll bar, while the list keeps scrolling
 * away from the live end, until it rests. The view's own scrolls, such as the one write a landing
 * makes, hold nothing; a scroll that reaches the live end lets go at once.
 */
function useReaderScroll<Window extends ShownWindow>(
  scroller: RefObject<HTMLDivElement | null>,
  shown: RefObject<Window>,
  setHeld: Dispatch<SetStateAction<Window | null>>,
): void {
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    let rest: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      clearTimeout(rest);
      rest = undefined;
      setHeld(null);
    };
    const hold = () => {
      const what = shown.current;
      // Committed before the input's own task ends, so no change that arrives after the input
      // renders unheld before it.
      if (rest === undefined) flushSync(() => setHeld((held) => held ?? what));
      clearTimeout(rest);
      rest = setTimeout(release, REST_MS);
    };
    const input = readerInput(element, hold);
    const scrolled = () => {
      if (rest === undefined && !input.recent()) return;
      if (atLiveEnd(element, shown.current.hasLater)) release();
      else hold();
    };
    element.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      clearTimeout(rest);
      input.stop();
      element.removeEventListener("scroll", scrolled);
    };
  }, [scroller, shown, setHeld]);
}
