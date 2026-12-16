import type { ConversationItem } from "@lervo/session-host-contract";
import {
  elementScroll,
  observeElementOffset,
  useVirtualizer,
  type Virtualizer,
} from "@tanstack/react-virtual";
import {
  type Key,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AT_END_PX, keepsReader, landedBelow } from "./reader-place";
import { useShownItems } from "./shown-rows";

/** A window of the conversation's items, and whether pages lie before or after it. */
interface ShownWindow {
  readonly items: readonly ConversationItem[];
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
}

/** The key of the conversation's first row. */
const FIRST_ROW = "first-row";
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
 * Below a reader who left the end, the virtualizer's size adjustment keeps their place, as it does
 * for any row that grows under the view (`keepsReader`). A row that lands below them is estimated
 * at 0 px (`useLandedBelow`), so it moves nothing until it mounts and the virtualizer adjusts for
 * its measured height. A row the reader pressed a line open or closed in keeps its top until their
 * next input, the end included, so the line stays under their pointer (`usePressedRow`).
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
  const below = useLandedBelow(shown, live);
  const count = shown.length;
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
    observeElementOffset: (instance, report) =>
      observeElementOffset(instance, (offset, scrolling) => report(Math.abs(offset), scrolling)),
    scrollToFn: (offset, options, instance) => elementScroll(-offset, options, instance),
  });
  // The virtualizer takes when to adjust for a row's new height on the instance, not as an option.
  const pressed = usePressedRow(scroller, getItemKey);
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) =>
    keepsReader(
      item,
      instance.scrollOffset ?? 0,
      instance.scrollRect?.height ?? 0,
      item.key === pressed.current,
    );

  const follow = useJump(virtualizer, window.hasLater);
  const placed = usePlacement(count > 0, input.continues, input.arriving);
  return { shown, behind, virtualizer, live, placed, follow };
}

/** The reader's inputs that end a pressed row's hold: each scrolls or presses something else. */
const NEXT_INPUTS = ["pointerdown", "wheel", "touchstart", "keydown"] as const;

/**
 * The key of the row the reader last pressed a line open or closed in (`aria-expanded`), held until
 * their next input, so the row keeps the line in place while its space moves (`keepsReader`).
 */
function usePressedRow(
  scroller: RefObject<HTMLDivElement | null>,
  keyOf: (index: number) => Key,
): RefObject<Key | null> {
  const pressed = useRef<Key | null>(null);
  const press = useEffectEvent((event: Event) => {
    const target = event.target instanceof Element ? event.target : null;
    const row = target?.closest("[aria-expanded]")?.closest("[data-index]");
    if (row !== null && row !== undefined)
      pressed.current = keyOf(Number(row.getAttribute("data-index")));
  });
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const release = () => {
      pressed.current = null;
    };
    for (const input of NEXT_INPUTS) element.addEventListener(input, release, { passive: true });
    element.addEventListener("click", press);
    return () => {
      for (const input of NEXT_INPUTS) element.removeEventListener(input, release);
      element.removeEventListener("click", press);
    };
  }, [scroller]);
  return pressed;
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
    setAtEnd(Math.abs(element.scrollTop) <= AT_END_PX);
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
