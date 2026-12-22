import type { ConversationItem } from "@lervo/session-host-contract";
import { observeElementOffset, useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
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
import { showsNothing } from "../model/shown-items";
import { useFollowEnd } from "./follow-end";
import { distanceFromEnd } from "./live-end";
import { useEarlierLanding, usePlacedRows } from "./placed-rows";
import { rowHeight } from "./row-height";
import { useShownItems } from "./shown-rows";

/** A window of the conversation's items, and whether pages lie before or after it. */
interface ShownWindow {
  readonly items: readonly ConversationItem[];
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
  readonly readBack?: boolean;
}

/** How the virtualizer hears where the scroll stands. */
type OffsetReport = (offset: number, scrolling: boolean) => void;

/** The key of the conversation's first row. */
const FIRST_ROW = "first-row";
/** A row's height before it is measured, for rows placed below the reader unmeasured. */
const ESTIMATED_ROW_PX = 72;
/** How many rows mount past each edge of the view. */
const OVERSCAN_ROWS = 8;
/**
 * How many viewports from either edge the next page loads, so each page lands out of sight instead
 * of under a wheel pressed against the edge (2026-11-28).
 */
const PREFETCH_VIEWPORTS = 1.5;

/**
 * The conversation's virtualized list, laid out from its top in reading order. WebKit, which the
 * app runs on, has no scroll anchoring, and a list laid out from its end (`column-reverse`) moved
 * the reader by whatever grew below them; laid out from the top, what grows below the reader moves
 * nothing they read. So the list writes the scroll in three places only: at the live end, to follow
 * it (`useFollowEnd`); once for each page that lands above the rows (`useEarlierLanding`), whose
 * rows were measured before they were placed (`usePlacedRows`); and at a jump to the latest.
 *
 * `rowsBox` is the box of the rows, below the room above them, which is `scrollMargin` tall.
 */
export function useConversationList<W extends ShownWindow>(input: {
  scroller: RefObject<HTMLDivElement | null>;
  /** The list's content, whose height is the scroll's. */
  content: RefObject<HTMLDivElement | null>;
  rowsBox: RefObject<HTMLDivElement | null>;
  scrollMargin: number;
  window: W;
  /** The items whose rows show nothing, now or once they are over. */
  over: ReadonlySet<string>;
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
  /** Where the placed rows start among `shown`; the virtual list's index 0 is `shown[from]`. */
  from: number;
  /** The items measured out of sight before they are placed, and when to measure them. */
  measuring: readonly ConversationItem[];
  opening: boolean;
  onMeasured: (heights: ReadonlyMap<string, number>) => void;
  /** Whether the room above the rows waits for earlier pages. */
  holdsEarlier: boolean;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  /** Whether the view stands at the conversation's live end. */
  live: boolean;
  placed: "now" | "arrive" | null;
  /** Goes to the end once `read` shows the newest page. */
  follow: (read: Promise<boolean>) => void;
} {
  const { scroller, window } = input;
  const { behind, shown } = useShownItems(window);
  const { from, sizeOf, measuring, opening, onMeasured } = usePlacedRows(shown);
  const startsConversation = !window.hasEarlier;
  const count = shown.length - from;
  const offsets = useRef<OffsetReport | null>(null);
  const scrollTo = useCallback(
    (top: number) => {
      const element = scroller.current;
      if (element === null) return;
      element.scrollTop = top;
      // The virtualizer hears the scroll's event a frame later; told now, it mounts the rows at the
      // new place before the frame paints instead of after.
      offsets.current?.(element.scrollTop, false);
    },
    [scroller],
  );
  const atEnd = useFollowEnd({
    scroller,
    content: input.content,
    follows: !window.hasLater,
    scrollTo,
  });
  const live = atEnd && !window.hasLater;
  const standsAt = useEffectEvent((atLive: boolean) => input.onLiveEnd(atLive));
  const readBack = window.readBack === true;
  useEffect(() => {
    if (live === readBack) standsAt(live);
  }, [live, readBack]);
  useEdgeLoads(scroller, input, window, from > 0);
  // The conversation's first item keeps one key, so the session's copy of the first message
  // replaces the stand-in of work just sent in place instead of mounting its row again.
  const getItemKey = useCallback(
    (index: number) => {
      const at = from + index;
      return at === 0 && startsConversation ? FIRST_ROW : (shown[at]?.itemId ?? index);
    },
    [shown, from, startsConversation],
  );
  // The interface does not use the React Compiler, so the virtualizer's unmemoizable functions
  // need no compiler support.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scroller.current,
    // A row placed above the reader stands at the height it was measured at before it was placed;
    // one placed below them unmeasured stands at an estimate, and a row that shows nothing at 0 px.
    estimateSize: (index) => {
      const item = shown[from + index];
      if (item === undefined) return ESTIMATED_ROW_PX;
      return sizeOf(item.itemId) ?? (showsNothing(item, input.over) ? 0 : ESTIMATED_ROW_PX);
    },
    getItemKey,
    overscan: OVERSCAN_ROWS,
    scrollMargin: input.scrollMargin,
    // Rows are measured to the fraction of a pixel, as they lay out (`rowHeight`).
    measureElement: (element, entry) => rowHeight(element, entry),
    observeElementOffset: (instance, report) => {
      offsets.current = report;
      return observeElementOffset(instance, report);
    },
  });
  const holdsEarlier = window.hasEarlier || from > 0;
  useEarlierLanding({
    rowsBox: input.rowsBox,
    shown,
    from,
    startOf: (index) => {
      const start = virtualizer.measurementsCache[index]?.start;
      return start === undefined ? undefined : start - input.scrollMargin;
    },
    holdsEarlier,
    // The scroll stands on whole pixels while rows are as tall as they lay out, so the write goes to
    // the nearest one and leaves the reader's rows within half a pixel of where they stood.
    scrollBy: (by) => {
      const element = scroller.current;
      if (element !== null) scrollTo(Math.round(element.scrollTop + by));
    },
  });
  const toEnd = () => {
    const element = scroller.current;
    if (element !== null) scrollTo(element.scrollHeight - element.clientHeight);
  };
  const follow = useJump(toEnd, window.hasLater, count);
  const placed = usePlacement(count > 0, input.continues, input.arriving, toEnd);
  return {
    shown,
    behind,
    from,
    measuring,
    opening,
    onMeasured,
    holdsEarlier,
    virtualizer,
    live,
    placed,
    follow,
  };
}

/**
 * Asks for the page at either edge the view is within reach of, at each scroll, so the page lands
 * as the reader rests at the end of what the view holds. While an earlier page is measured before
 * it is placed, the list asks for no other earlier page.
 */
function useEdgeLoads(
  scroller: RefObject<HTMLDivElement | null>,
  loaders: { onLoadEarlier: () => void; onLoadLater: () => void },
  window: ShownWindow,
  measuringEarlier: boolean,
): void {
  const load = useEffectEvent((element: HTMLElement, edges = BOTH_EDGES) => {
    const reach = element.clientHeight * PREFETCH_VIEWPORTS;
    const toEarlier = edges.earlier && window.hasEarlier && !measuringEarlier;
    if (toEarlier && element.scrollTop < reach) loaders.onLoadEarlier();
    if (edges.later && window.hasLater && distanceFromEnd(element) < reach) loaders.onLoadLater();
  });
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const scrolled = () => load(element);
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
  }, [scroller, grown.edges, measuringEarlier]);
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
 * that places a window reaching the live end. A read that fails ends the jump where the reader is.
 */
function useJump(
  toEnd: () => void,
  hasLater: boolean,
  count: number,
): (read: Promise<boolean>) => void {
  const [jumps, setJumps] = useState(0);
  const waiting = useRef(false);
  const go = useEffectEvent(toEnd);
  useLayoutEffect(() => {
    if (!waiting.current || hasLater || count === 0) return;
    waiting.current = false;
    go();
  }, [jumps, hasLater, count]);
  return useCallback((read: Promise<boolean>) => {
    waiting.current = true;
    setJumps((jumped) => jumped + 1);
    void read.then((reaches) => {
      if (!reaches) waiting.current = false;
    });
  }, []);
}

/**
 * When the list first shows: in the commit that first places its rows, at its end; it then fades
 * in. A list placed while its view still arrives, or one that continues a list already on screen,
 * such as new work's first message, shows at once.
 */
function usePlacement(
  hasItems: boolean,
  continues: boolean,
  arriving: boolean,
  toEnd: () => void,
): "now" | "arrive" | null {
  const [placed, setPlaced] = useState<"now" | "arrive" | null>(null);
  const opens = useEffectEvent(toEnd);
  useLayoutEffect(() => {
    if (placed !== null || !hasItems) return;
    opens();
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
