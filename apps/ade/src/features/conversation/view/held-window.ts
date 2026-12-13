import type { ConversationItem } from "@lervo/session-host-contract";
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  createContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { atLiveEnd, endWithinReach } from "./live-end";
import { readerInput } from "./reader-input";

/** How long after its last scroll event the reader's scroll counts as at rest. */
const REST_MS = 150;

interface ShownWindow {
  readonly items: readonly ConversationItem[];
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
}

/**
 * Whether the reader's scroll holds what the list shows. A row that grows on its own while it
 * shows the same item, as a streaming reply's pace reveals text that already arrived, waits while
 * this holds, so its growth lands with the rest of what waited (pli_293eb314).
 */
export const ReaderHolds = createContext(false);

/**
 * Whether the reader's scroll still moves the list, or rests away from the live end. While it
 * moves, a change that needs a scroll write would land against it; at rest, only the pages the
 * reader scrolls into or past land.
 */
type ReaderScroll = "moving" | "resting";

/** What the reader's scroll holds: the window the list showed, and whether their scroll rests. */
interface Hold<Window> {
  readonly window: Window;
  readonly scroll: ReaderScroll;
}

/**
 * What the list shows of `current` while the reader is away from the live end: the items an
 * earlier page adds before the first item it shows, then every item it shows as it showed them,
 * including any the window dropped from its start, and everything else as it showed it, such as
 * whether the agent still works on the last turn. A `current` that shares no item with what the
 * list shows is another place in the conversation, as after a jump, and is shown as it is.
 *
 * At rest, a window that ends before the live end, or one that newly does, as when an earlier page
 * passed the window's bound or a later page reached the live end, is shown as it is: what changed
 * below the reader is a page they scroll into, which lands once. Between two windows that both
 * reach the live end, what changed below the reader is what the agent did there, which waits
 * until they return to it.
 */
export function heldWindow<Window extends ShownWindow>(
  shown: Window,
  current: Window,
  scroll: ReaderScroll,
): Window {
  if (scroll === "resting" && (shown.hasLater || current.hasLater)) return current;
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
 * dropped when an earlier one passes the window's bound. Each of those needs a scroll write, and a
 * write made while the platform scrolls the list on its own thread lands a frame late or over the
 * reader's next step (pli_40fa7ee0, pli_293eb314).
 *
 * So from the reader's input until they return to the live end, the list holds what it showed and
 * takes only the earlier items a page adds above it. What the agent does at the live end waits for
 * them, as the view stays put while they read (ADE motion, "Following the stream"). Taken whenever
 * the reader's scroll rested, each streamed word needed a write, and one fell in the frame of the
 * reader's next input (pli_293eb314). Below the reader, only a page they scroll into or past lands,
 * once, at rest, and so does what waited at the live end once their scroll rests within the reach
 * where the next page loads: it lands out of sight, before they read down to it. Held until they
 * reached the live end, all of it landed there at once, and what they had not read yet jumped past.
 *
 * The reader's scroll starts with their input, not with the scroll event the browser sends a frame
 * later: a reply that grew in that frame was taken as the list followed the live end, and either
 * grew below the reader or pulled them back to the end (pli_293eb314). So their input holds what
 * the list last showed, at once. `holding` says whether it holds, for the rows' own growth
 * (`ReaderHolds`).
 */
export function useHeldWindow<Window extends ShownWindow>(
  current: Window,
  scroller: RefObject<HTMLDivElement | null>,
): { readonly window: Window; readonly holding: boolean } {
  // What the list showed last, which the reader's input holds.
  const shown = useRef(current);
  // The newest window, which lands when the reader's scroll rests near the end of what it shows.
  const latest = useRef(current);
  const [hold, setHold] = useState<Hold<Window> | null>(null);
  useReaderScroll(scroller, shown, latest, setHold);
  const next = hold === null ? current : heldWindow(hold.window, current, hold.scroll);
  if (hold !== null && next !== hold.window) setHold({ window: next, scroll: hold.scroll });
  useLayoutEffect(() => {
    shown.current = next;
    latest.current = current;
  });
  return { window: next, holding: hold !== null };
}

/**
 * Holds what the list showed from the reader's own input, a wheel, including a trackpad's
 * momentum, a scroll key, or a press on the scroll bar, until the list reaches the live end. Their
 * scroll moves until it rests, and a scroll event extends it only while it moves, or while they
 * keep the scroll bar pressed, which moves the list with no input. At rest, only their next input
 * moves it again, so the write of a page that lands at rest holds nothing (pli_293eb314). A rest
 * within reach of the end of what the list shows takes the newest window once.
 */
function useReaderScroll<Window extends ShownWindow>(
  scroller: RefObject<HTMLDivElement | null>,
  shown: RefObject<Window>,
  latest: RefObject<Window>,
  setHold: Dispatch<SetStateAction<Hold<Window> | null>>,
): void {
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    // Set while the reader's scroll moves, until it rests.
    let rest: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      clearTimeout(rest);
      rest = undefined;
      setHold(null);
    };
    const rested = () => {
      rest = undefined;
      if (atLiveEnd(element, shown.current.hasLater)) setHold(null);
      else {
        const lands = endWithinReach(element);
        setHold((hold) =>
          hold === null
            ? null
            : { window: lands ? latest.current : hold.window, scroll: "resting" },
        );
      }
    };
    const move = () => {
      const what = shown.current;
      // Committed before the input's own task ends, so no change that arrives after the input
      // renders unheld, or lands as at rest, before it.
      if (rest === undefined) {
        flushSync(() =>
          setHold((hold) =>
            hold?.scroll === "moving" ? hold : { window: hold?.window ?? what, scroll: "moving" },
          ),
        );
      }
      clearTimeout(rest);
      rest = setTimeout(rested, REST_MS);
    };
    const input = readerInput(element, move);
    const scrolled = () => {
      if (atLiveEnd(element, shown.current.hasLater)) release();
      else if (rest !== undefined || input.pressed()) move();
    };
    element.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      clearTimeout(rest);
      input.stop();
      element.removeEventListener("scroll", scrolled);
    };
  }, [scroller, shown, latest, setHold]);
}
