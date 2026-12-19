import type { ConversationItem } from "@lervo/session-host-contract";
import {
  elementScroll,
  measureElement,
  observeElementOffset,
  useVirtualizer,
  type VirtualItem,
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

import { grownEdges } from "../model/grown-edges";
import { landedBelow } from "./landed-below";
import { distanceFromEnd, standsAtEnd } from "./live-end";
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
 * The conversation's virtualized list, built as the owner's reference chat list builds one
 * (RoomMessageList.tsx): a scroller laid out from its end (`column-reverse`), whose scroll is 0 at
 * the end and negative above it, and a virtual list in reverse, its index 0 the newest row. The
 * virtualizer counts its offset from the end: it reads the scroll's distance from the end
 * (`observeElementOffset`) and writes its negative (`scrollToFn`). The layout itself keeps the
 * reader's place for every row above them: a page of earlier rows lands above, and a row above
 * that is measured or changes grows away from them. At the end, a growing reply and each new row
 * stay at the end the same way.
 *
 * A row between the reader and the end that is measured or changes moves them by its change, and
 * the virtualizer's own size adjustment, as it ships, moves their scroll by the same amount. Its
 * offset counts from the end, so the adjustment is written with the offset, as the negative of
 * both; the reference wrote the adjustment with the opposite sign and doubled the move. A row that
 * lands below a reader who left the end is estimated at 0 px (`landedBelow`), so it moves nothing
 * until it mounts and the adjustment takes its measured height.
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
  /**
   * Whether the reader stands at the live end, told as it changes from what the window knows
   * (`readBack`): away from it, the window drops none of the rows they read.
   */
  onLiveEnd: (live: boolean) => void;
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
  const standsAt = useEffectEvent((atLive: boolean) => input.onLiveEnd(atLive));
  const readBack = window.readBack === true;
  useEffect(() => {
    if (live === readBack) standsAt(live);
  }, [live, readBack]);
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
    measureElement: measuredExactly,
    overscan: OVERSCAN_ROWS,
    paddingStart: input.endRoom,
    paddingEnd: input.startRoom,
    observeElementOffset: (instance, report) =>
      observeElementOffset(instance, (offset, scrolling) =>
        report(distanceFromEnd(offset), scrolling),
      ),
    scrollToFn: (offset, { adjustments = 0, behavior }, instance) =>
      elementScroll(-(offset + adjustments), behavior === undefined ? {} : { behavior }, instance),
  });
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = movesWithRowsBelow;

  const follow = useJump(virtualizer, window.hasLater);
  const placed = usePlacement(count > 0, input.continues, input.arriving);
  return { shown, behind, virtualizer, live, placed, follow };
}

/**
 * A row's height as the layout has it, to the fraction of a pixel. The rows stand in the layout,
 * and the rows not mounted stand as the padding the virtualizer sums, so a measure rounded to whole
 * pixels, as the virtualizer's own measure is, leaves its fraction in the padding: each row that
 * mounts below the reader then moves them by it (a tool line is 26.203125 px tall in WebKit).
 */
function measuredExactly(
  element: Element,
  entry: ResizeObserverEntry | undefined,
  instance: Virtualizer<HTMLDivElement, Element>,
): number {
  const box = entry?.borderBoxSize[0];
  return box === undefined ? measureElement(element, entry, instance) : box.blockSize;
}

/**
 * Whether a row's change of size moves the scroll with it: every row whose edge nearest the end
 * stands below the view's bottom edge, measured for the first time or again, in either direction.
 * In this reversed list a row grows away from the end, so a row below the view, or one that spans
 * its bottom edge, moves every row the reader sees by its change unless the scroll moves with it.
 * The virtualizer's own rule is made for a list that grows toward its end: it moves the scroll for
 * a row it measures again only when the row stands wholly before the view, since a spanning row
 * there grows below the reader's line, and not while the scroll runs back toward the row, which in
 * this list is the reader scrolling down to the live end.
 */
function movesWithRowsBelow(
  item: VirtualItem,
  _delta: number,
  instance: Virtualizer<HTMLDivElement, Element>,
): boolean {
  return item.start < (instance.scrollOffset ?? 0);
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
 * Whether the view rests at the list's end, heard at each scroll: the virtualizer renders again
 * only when its range changes. Each scroll asks for the page at either edge the view is within
 * reach of, so the page lands as the reader rests at the end of what the view holds.
 */
function useAtEnd(
  scroller: RefObject<HTMLDivElement | null>,
  loaders: { onLoadEarlier: () => void; onLoadLater: () => void },
  window: ShownWindow,
): boolean {
  const [atEnd, setAtEnd] = useState(true);
  const load = useEffectEvent((element: HTMLElement, edges = BOTH_EDGES) => {
    const offset = distanceFromEnd(element.scrollTop);
    const reach = element.clientHeight * PREFETCH_VIEWPORTS;
    const toStart = element.scrollHeight - element.clientHeight - offset;
    if (edges.earlier && window.hasEarlier && toStart < reach) loaders.onLoadEarlier();
    if (edges.later && window.hasLater && offset < reach) loaders.onLoadLater();
  });
  const heard = useEffectEvent((element: HTMLElement) => {
    setAtEnd(standsAtEnd(element));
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
  // scroll, so the page within reach is asked for at each edge the window grows at. An edge the
  // window only dropped items from asks for nothing, so a window that fits within reach of both
  // edges does not trade one edge's page for the other's without end.
  const [grown, setGrown] = useState({ items: NO_ITEMS, edges: BOTH_EDGES });
  if (grown.items !== window.items)
    setGrown({ items: window.items, edges: grownEdges(grown.items, window.items) });
  useEffect(() => {
    const element = scroller.current;
    if (element !== null) load(element, grown.edges);
  }, [scroller, grown.edges]);
  return atEnd;
}

/** Both edges of the window. */
const BOTH_EDGES: { readonly earlier: boolean; readonly later: boolean } = {
  earlier: true,
  later: true,
};
/** No items, as before the first window. */
const NO_ITEMS: readonly ConversationItem[] = [];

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
