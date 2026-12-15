import { motion } from "@lervo/design-tokens";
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

import { atLiveEnd, withinReach } from "./live-end";
import { readerInput } from "./reader-input";

interface ShownWindow {
  readonly items: readonly ConversationItem[];
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
}

/** What the list holds: the window it showed when the reader's scroll started, and what it shows. */
interface Held<Window> {
  readonly start: Window;
  readonly shown: Window;
}

/**
 * Whether the reader's scroll holds what the list shows. A row that grows on its own while it
 * shows the same item, as a streaming reply's pace reveals text that already arrived, waits while
 * this holds, so its growth lands with the rest of what waited (pli_293eb314).
 */
export const ReaderHolds = createContext(false);

/**
 * What the list shows of `current` while the reader is away from the live end: the items an
 * earlier page adds before the first item it shows, then every item it shows as it showed them,
 * including any the window dropped from its start, and everything else as it showed it, such as
 * whether the agent still works on the last turn. A `current` that shares no item with what the
 * list shows is another place in the conversation, as after a jump, and is shown as it is.
 *
 * A window that ends before the live end, or one that newly does, as when an earlier page passed
 * the window's bound or a later page reached the live end, is shown as it is, while the reader
 * scrolls too: what changed below them, a page that lands or drops and the rows it changes there,
 * is kept where they read by the view (`useKeptPlace`), which moves none of their rows. Held until
 * their scroll rested, a later page left a reader who scrolled on into that room with nothing to read
 * (pli_39f42f88). Between two windows that both reach the live end, what changed below the reader
 * is what the agent did there, which waits until they return to it.
 *
 * What the agent did at the live end while the reader was away waits too, after the later pages
 * bring the window back to it (`start`, `beforeLiveEnd`): the list never showed those items, so no
 * room waits for them, and taken with the page that brings them they grew the list below the
 * reader and moved their rows by all they added, up to 1120 px (pli_39f42f88). It waits only until
 * the reader comes within reach of the list's end, and lands there below them.
 */
export function heldWindow<Window extends ShownWindow>(
  shown: Window,
  current: Window,
  start: Window = shown,
): Window {
  const taken = beforeLiveEnd(current, start);
  if (shown.hasLater || taken.hasLater) return taken;
  const ids = new Set(shown.items.map((item) => item.itemId));
  const at = taken.items.findIndex((item) => ids.has(item.itemId));
  if (at === -1) return taken;
  if (at === 0 && taken.hasEarlier === shown.hasEarlier) return shown;
  return {
    ...shown,
    items: [...taken.items.slice(0, at), ...shown.items],
    hasEarlier: taken.hasEarlier,
  };
}

/**
 * `current` up to the live end the list showed when the reader's scroll started (`start`), with
 * that last item as it showed it and everything else as `start` showed it, such as whether the
 * agent still works on the last turn. Anything after it is what the agent did since, and the list
 * takes it when the reader returns to the live end. `current` as it is when `start` ended before the
 * live end or `current` does not reach that item.
 */
function beforeLiveEnd<Window extends ShownWindow>(current: Window, start: Window): Window {
  const last = start.items.at(-1);
  if (start.hasLater || last === undefined) return current;
  const at = current.items.findIndex((item) => item.itemId === last.itemId);
  if (at === -1) return current;
  return {
    ...start,
    items: [...current.items.slice(0, at), last],
    hasEarlier: current.hasEarlier,
    hasLater: false,
  };
}

/**
 * The window the list shows (ADE motion, "Following the stream"). The list lays out from its end,
 * so the browser keeps the reader's place when anything changes above them, but nothing it does
 * keeps their place when the list changes below them: the reply an agent streams at the live end,
 * the items it adds there, the line that closes the agent's turn when it stops, and the newest page
 * dropped when an earlier one passes the window's bound. Each of those moves the reader's rows by
 * all it changed below them, and a scroll write to move them back, made while the platform
 * scrolls the list on its own thread, lands a frame late or over the reader's next step
 * (pli_40fa7ee0, pli_293eb314).
 *
 * So from the reader's input until they return to the live end, the list holds what it showed and
 * takes only the earlier items a page adds above it. What the agent does at the live end waits for
 * them, as the view stays put while they read (ADE motion, "Following the stream"). Taken whenever
 * the reader's scroll rested, each streamed word moved their rows (pli_293eb314). Below the reader,
 * only pages land, and the view keeps the reader's rows as they do (`useKeptPlace`). What waited at
 * the live end lands when they reach it, where the list follows the end, or when they rest within
 * reach of it, where the view takes back in one write what it grew below them. Landed while they
 * still scrolled there, it moved their rows by all it added (pli_39f42f88).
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
  const [hold, setHold] = useState<Held<Window> | null>(null);
  useReaderScroll(scroller, shown, setHold);
  const next = hold === null ? current : heldWindow(hold.shown, current, hold.start);
  if (hold !== null && next !== hold.shown) setHold({ ...hold, shown: next });
  useLayoutEffect(() => {
    shown.current = next;
  });
  return { window: next, holding: hold !== null };
}

/** Where the reader's scroll is, as the list's end sees it. */
interface ScrollPlace {
  /** The view shows the live end, where the list follows what the agent adds (`atLiveEnd`). */
  readonly atLiveEnd: boolean;
  /** The view is within reach of the list's end (`withinReach`). */
  readonly withinReach: boolean;
}

/**
 * Whether the list lets go of what it holds while the reader still scrolls: at the live end, where
 * the list follows what the agent adds, or within reach of the end of a window that ends before
 * the live end, where the room below its last row takes back what lands while they scroll, and a
 * page the room cannot take whole waits for their rest (`useKeptPlace`). A window that ends at the live end has no room, so what the agent added there
 * waits until they rest, and the view takes it back in one write as they do. Let go while they still
 * scrolled, the reply an agent streams grew below them and moved their row by each word, 37 px in
 * the headless check (2026-12-14; pli_39f42f88).
 */
export function releasesWhileScrolling(place: ScrollPlace, shown: ShownWindow): boolean {
  return place.atLiveEnd || (shown.hasLater && place.withinReach);
}

/**
 * Holds what the list showed from the reader's own input, a wheel, including a trackpad's
 * momentum, a scroll key, or a press on the scroll bar, until their scroll may take what waited
 * (`releasesWhileScrolling`), or until it rests within reach of the list's end (`withinReach`), where
 * what waited lands below them while the view keeps their place. Their scroll moves until no scroll
 * event came for a moment and no input came for as long as the view counts a scroll as theirs
 * (`ReaderInput.recent`), the same rest at which the view keeps their place. A scroll event extends
 * it only while it moves, or while they keep the scroll bar pressed, which moves the list with no
 * input. At rest, only their next input moves it again, so a page that lands at rest holds nothing
 * (pli_293eb314).
 */
function useReaderScroll<Window extends ShownWindow>(
  scroller: RefObject<HTMLDivElement | null>,
  shown: RefObject<Window>,
  setHold: Dispatch<SetStateAction<Held<Window> | null>>,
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
      if (input.recent()) {
        rest = setTimeout(rested, motion.scrollRestMs);
        return;
      }
      rest = undefined;
      if (withinReach(element)) setHold(null);
    };
    const move = () => {
      const what = shown.current;
      // Committed before the input's own task ends, so no change that arrives after the input
      // renders unheld before it.
      if (rest === undefined)
        flushSync(() => setHold((hold) => hold ?? { start: what, shown: what }));
      clearTimeout(rest);
      rest = setTimeout(rested, motion.scrollRestMs);
    };
    const input = readerInput(element, move);
    const scrolled = () => {
      const what = shown.current;
      const place = {
        atLiveEnd: atLiveEnd(element, what.hasLater),
        withinReach: withinReach(element),
      };
      if (releasesWhileScrolling(place, what)) release();
      else if (rest !== undefined || input.pressed()) move();
    };
    element.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      clearTimeout(rest);
      input.stop();
      element.removeEventListener("scroll", scrolled);
    };
  }, [scroller, shown, setHold]);
}
