import type { ConversationItem } from "@lervo/session-host-contract";
import {
  elementScroll,
  measureElement,
  observeElementOffset,
  useVirtualizer,
  type Virtualizer,
} from "@tanstack/react-virtual";
import {
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { landedBelow } from "./landed-below";
import { useShownItems } from "./shown-rows";

/** A window of the conversation's items, and whether pages lie before or after it. */
interface ShownWindow {
  readonly items: readonly ConversationItem[];
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
  readonly readBack?: boolean;
}

/** The key of the conversation's first row. */
const FIRST_ROW = "first-row";
/**
 * How far above its end the view still stands at the live end, so a bounce or a fractional rest at
 * the end keeps following, while a reader who scrolls a few pixels up stops following.
 */
const LIVE_END_PX = 4;
/** A row's height before it is measured. */
const ESTIMATED_ROW_PX = 72;
/** How many rows mount past each edge of the view. */
const OVERSCAN_ROWS = 8;
/**
 * How many viewports from either edge the next page loads, so each page lands out of sight instead
 * of under a wheel pressed against the edge (2026-11-28).
 */
const PREFETCH_VIEWPORTS = 1.5;

/**
 * The conversation's virtualized list, built as the owner's reference chat list builds one: a
 * scroller laid out from its end (`column-reverse`), whose scroll is 0 at the end and negative above
 * it, and a virtual list in reverse, its index 0 the newest row. The virtualizer counts its offset
 * from the end: it reads the scroll's distance from the end (`observeElementOffset`) and writes its
 * negative (`scrollToFn`). The layout itself keeps the reader's place: a page of earlier rows lands
 * above them, and every row above them that is measured or changes stands above, so none moves what
 * they read. At the end, a growing reply and each new row stay at the end the same way.
 *
 * Away from the end, a row below the view that is measured or changes moves the view by its change
 * through the virtualizer's own size adjustment, left at its default. Counted from the end, the
 * adjustment's sign is the offset's, so the list writes it itself, from where the view stands
 * (`useAdjust`). Two ADE cases add a rule each. A row that lands while the reader reads back, as
 * an agent's next message does, is estimated at 0 px until it mounts and is measured
 * (`useLandedBelow`); estimated taller, it moved every row they read before any measure. A row the
 * reader pressed a line open or closed in keeps its top until their next input (`useHeldRow`); its
 * space opens above it in a list laid out from its end, and on 0.93.0 a line opened at the live end
 * slid up by its details' height.
 *
 * `endRoom` is the room under the newest row, which the dock covers; `startRoom` is the room above
 * the first row, where the earlier page's failure line stands.
 */
export function useConversationList<W extends ShownWindow>(input: {
  scroller: RefObject<HTMLDivElement | null>;
  window: W;
  endRoom: number;
  startRoom: number;
  /** Shows the list at once, when the view continues one already on screen. */
  continues: boolean;
  /** Whether the view around the list still arrives, so a list placed now fades with it alone. */
  arriving: boolean;
  onLoadEarlier: () => void;
  onLoadLater: () => void;
  /** The reader stands at the live end of a window read back, which then ends its reading back. */
  onLiveEnd: () => void;
}): {
  /** The items the list shows, from its window's first whole turn, and how many come before. */
  shown: readonly ConversationItem[];
  behind: number;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  /** Whether the view stands at the conversation's live end. */
  live: boolean;
  placed: "now" | "arrive" | null;
  /** Goes to the end once `read` shows the newest page. */
  follow: (read: Promise<boolean>) => void;
} {
  const { scroller, window } = input;
  const { behind, shown } = useShownItems(window);
  const startsConversation = !window.hasEarlier;
  const atEnd = useAtEnd(scroller, input, window);
  const live = atEnd && !window.hasLater;
  const reachedLiveEnd = useEffectEvent(() => input.onLiveEnd());
  const readBack = window.readBack === true;
  useEffect(() => {
    if (live && readBack) reachedLiveEnd();
  }, [live, readBack]);
  const below = useLandedBelow(shown, live);
  const count = shown.length;
  const adjust = useAdjust();
  useHeldRow(scroller, adjust);
  // The conversation's first item keeps one key, so the session's copy of the first message
  // replaces the stand-in of work just sent in place instead of mounting its row again.
  const getItemKey = useCallback(
    (index: number) => {
      const at = count - 1 - index;
      return at === 0 && startsConversation ? FIRST_ROW : (shown[at]?.itemId ?? index);
    },
    [shown, count, startsConversation],
  );
  // The interface does not use the React Compiler, so the virtualizer's unmemoizable functions
  // need no compiler support.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => (index < below ? 0 : ESTIMATED_ROW_PX),
    getItemKey,
    overscan: OVERSCAN_ROWS,
    paddingStart: input.endRoom,
    paddingEnd: input.startRoom,
    // The virtualizer rounds a measured row to whole pixels, so its adjustments summed to a pixel
    // more or less than the rows moved; a row is measured as the browser lays it out instead.
    measureElement: (element, entry, instance) => {
      const box = entry?.borderBoxSize[0];
      return box === undefined ? measureElement(element, entry, instance) : box.blockSize;
    },
    observeElementOffset: (instance, report) =>
      observeElementOffset(instance, (offset, scrolling) => report(Math.abs(offset), scrolling)),
    scrollToFn: (offset, { adjustments = 0, ...options }, instance) => {
      if (adjustments === 0) elementScroll(-offset, options, instance);
      else adjust(instance.scrollElement, adjustments, options);
    },
  });

  const follow = useJump(virtualizer, window.hasLater);
  const placed = usePlacement(count > 0, input.continues, input.arriving);
  return { shown, behind, virtualizer, live, placed, follow };
}

/** Moves the view by a size adjustment, counted from the end. */
type Adjust = (
  element: HTMLDivElement | null,
  by: number,
  options: { behavior?: ScrollBehavior },
) => void;

/**
 * Moves the view away from the end by a size adjustment, from wherever it stands now: written from
 * the offset the virtualizer last heard, it undid a scroll the reader made since. Rows measure in
 * fractions of a pixel and a scroll lands on whole ones, so each move is whole pixels and the
 * fraction left goes into the next: dropped, it moved a kept line by a pixel over one opening.
 */
function useAdjust(): Adjust {
  const owed = useRef(0);
  return useCallback((element, by, options) => {
    if (element === null) return;
    const want = by + owed.current;
    const move = Math.round(want);
    owed.current = want - move;
    if (move !== 0) element.scrollBy({ top: -move, ...options });
  }, []);
}

/** The reader's inputs that end a held row: each scrolls or presses something else. */
const NEXT_INPUTS = ["pointerdown", "wheel", "touchstart", "keydown"] as const;

/**
 * Holds the top of the row the reader last pressed a line open or closed in (`aria-expanded`)
 * until their next input: each change of the row's height moves the view by as much, so the line
 * stays under their pointer, at the live end too. The row is in view, so the virtualizer's own
 * adjustment, which takes only rows below the view, never counts it twice.
 */
function useHeldRow(scroller: RefObject<HTMLDivElement | null>, adjust: Adjust): void {
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    let held: ResizeObserver | null = null;
    const release = () => {
      held?.disconnect();
      held = null;
    };
    const press = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      const row = target?.closest("[aria-expanded]")?.closest("[data-index]");
      if (row === null || row === undefined) return;
      release();
      // Read before the press renders, so the row's first change counts from its height as pressed.
      let was = row.getBoundingClientRect().height;
      held = new ResizeObserver(([entry]) => {
        const size = entry?.borderBoxSize[0]?.blockSize;
        if (size === undefined) return;
        adjust(element, size - was, {});
        was = size;
      });
      held.observe(row);
    };
    for (const input of NEXT_INPUTS) element.addEventListener(input, release, { passive: true });
    element.addEventListener("click", press);
    return () => {
      for (const input of NEXT_INPUTS) element.removeEventListener(input, release);
      element.removeEventListener("click", press);
      release();
    };
  }, [scroller, adjust]);
}

/**
 * How many of the newest rows landed after the reader left the end. They stand below the reader,
 * so they are estimated at 0 px and move nothing until they mount and are measured.
 */
function useLandedBelow(shown: readonly ConversationItem[], live: boolean): number {
  const newest = shown.at(-1)?.itemId ?? null;
  const [left, setLeft] = useState<string | null>(null);
  // The newest row when the reader left the end, derived as each render sees `live` change.
  if (live ? left !== null : left === null && newest !== null) setLeft(live ? null : newest);
  return live ? 0 : landedBelow(shown, left);
}

/**
 * Whether the view rests at the list's end, heard at each scroll: the virtualizer renders again only
 * when its range changes. Each scroll and each window also asks for the page at either edge the
 * view is within reach of.
 */
function useAtEnd(
  scroller: RefObject<HTMLDivElement | null>,
  loaders: { onLoadEarlier: () => void; onLoadLater: () => void },
  window: ShownWindow,
): boolean {
  const [atEnd, setAtEnd] = useState(true);
  const load = useEffectEvent((element: HTMLElement) => {
    const offset = Math.abs(element.scrollTop);
    const reach = element.clientHeight * PREFETCH_VIEWPORTS;
    const toStart = element.scrollHeight - element.clientHeight - offset;
    if (window.hasEarlier && toStart < reach) loaders.onLoadEarlier();
    if (window.hasLater && offset < reach) loaders.onLoadLater();
  });
  const heard = useEffectEvent((element: HTMLElement) => {
    setAtEnd(Math.abs(element.scrollTop) <= LIVE_END_PX);
    load(element);
  });
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const scrolled = () => heard(element);
    element.addEventListener("scroll", scrolled, { passive: true });
    return () => element.removeEventListener("scroll", scrolled);
  }, [scroller]);
  // A page that lands can show no row, as one inside a turn longer than a page: the list hears no
  // scroll, so the pages within reach are asked for whenever the window changes too.
  useEffect(() => {
    const element = scroller.current;
    if (element !== null) load(element);
  }, [scroller, window.items]);
  return atEnd;
}

/**
 * The jump to the latest: it waits for `read` of the newest page, and goes to the end in the commit
 * that shows a window reaching the live end. A read that fails ends the jump where the reader is.
 */
function useJump(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  hasLater: boolean,
): (read: Promise<boolean>) => void {
  const [jumps, setJumps] = useState(0);
  const waiting = useRef(false);
  useLayoutEffect(() => {
    if (!waiting.current || hasLater) return;
    waiting.current = false;
    virtualizer.scrollToOffset(0);
  }, [virtualizer, jumps, hasLater]);
  return useCallback((read: Promise<boolean>) => {
    waiting.current = true;
    setJumps((jumped) => jumped + 1);
    void read.then((reaches) => {
      if (!reaches) waiting.current = false;
    });
  }, []);
}

/**
 * When the list first shows: in the commit that first has its rows, since a list laid out from its
 * end opens at its end; it then fades in. A list placed while its view still arrives, or one that
 * continues a list already on screen, such as new work's first message, shows at once.
 */
function usePlacement(
  hasItems: boolean,
  continues: boolean,
  arriving: boolean,
): "now" | "arrive" | null {
  const [placed, setPlaced] = useState<"now" | "arrive" | null>(null);
  useLayoutEffect(() => {
    if (placed !== null || !hasItems) return;
    // `lervo:` marks time each step of opening a conversation for the interface harness.
    performance.mark("lervo:conversation-rows");
    performance.mark("lervo:conversation-placed");
    // Placed in the commit that first has its rows, after their mark above; placing it during
    // render would skip that mark.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPlaced(continues || arriving ? "now" : "arrive");
  }, [placed, hasItems, continues, arriving]);
  return placed;
}
