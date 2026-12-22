import type { ConversationItem } from "@lervo/session-host-contract";
import { measureElement, useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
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
import { useDockRoom } from "./dock-room";
import { END_PX, standsAtEnd } from "./live-end";
import { estimatedRowHeight } from "./row-estimate";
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
/** How many rows mount past each edge of the view. */
const OVERSCAN_ROWS = 8;
/** How many viewports from either edge the next page loads, so it lands out of sight. */
const PREFETCH_VIEWPORTS = 1.5;

/**
 * The conversation's virtualized list, in reading order from the top. The virtualizer's own chat
 * settings keep the reader's place, and the list adds no correction to them: `anchorTo: "end"`
 * keeps the row being read while earlier pages land and rows above it are measured, and follows a
 * row that grows while the view stands at the end. What else changes there, the list follows itself
 * (`useEndInView`): the virtualizer's `followOnAppend` knows only a new last row, and a room also
 * gains rows before its last (`roomView`) and changes the last one in place (pli_108b245e).
 *
 * It does not lay out from its end (`column-reverse`): the WebKit the app runs on paints such a
 * scroller one frame off by the change of its height when that changes during a scroll, and a
 * virtual list's height changes each time a row is first measured (conversation-scroll.md).
 *
 * `startRoom` is the room above the first row, where the earlier page's failure line stands. The
 * room under the newest row, which `dock` covers, is the list's own end padding (`useDockRoom`).
 * Held by the newest row, it passed from row to row as each arrived: both rows counted it for a
 * frame, so the view went that far past the end and came back (pli_7a1de43e).
 */
export function useConversationList<W extends ShownWindow>(input: {
  scroller: RefObject<HTMLDivElement | null>;
  window: W;
  /** The items whose rows show nothing, now or once they are over. */
  over: ReadonlySet<string>;
  startRoom: number;
  /** What floats over the list's end, such as the reply card. */
  dock: RefObject<HTMLElement | null>;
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
  const count = shown.length;
  // The conversation's first item keeps one key, so the session's copy of the first message
  // replaces the stand-in of work just sent in place instead of mounting its row again.
  const getItemKey = useCallback(
    (index: number) => {
      return index === 0 && startsConversation ? FIRST_ROW : (shown[index]?.itemId ?? index);
    },
    [shown, startsConversation],
  );
  const [atEnd, setAtEnd] = useState(true);
  const live = atEnd && !window.hasLater;
  const endRoom = useDockRoom(input.dock, live);
  // The interface does not use the React Compiler, so the virtualizer's unmemoizable functions
  // need no compiler support.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => {
      const item = shown[index];
      return item === undefined ? 0 : estimatedRowHeight(item, input.over);
    },
    getItemKey,
    overscan: OVERSCAN_ROWS,
    paddingStart: input.startRoom,
    paddingEnd: endRoom,
    anchorTo: "end",
    scrollEndThreshold: END_PX,
    // A row is measured as the browser lays it out, to the fraction of a pixel, so the rows not
    // mounted keep the height they had.
    measureElement: (element, entry, instance) => {
      const box = entry?.borderBoxSize[0];
      return box === undefined ? measureElement(element, entry, instance) : box.blockSize;
    },
  });
  useEdges(scroller, virtualizer, input, window, setAtEnd);
  const standsAt = useEffectEvent((atLive: boolean) => input.onLiveEnd(atLive));
  const readBack = window.readBack === true;
  useEffect(() => {
    if (live === readBack) standsAt(live);
  }, [live, readBack]);
  const follow = useJump(virtualizer, window.hasLater);
  const placed = usePlacement(virtualizer, count > 0, input.continues, input.arriving);
  useEndInView(scroller, virtualizer, live, shown, endRoom);
  return { shown, behind, virtualizer, live, placed, follow };
}

/**
 * Tells whether the view rests at the list's end, heard at each scroll. Each scroll also asks for the
 * page at either edge the view is within reach of. A page that lands can show no row, as one inside
 * a turn longer than a page, so the list asks again at each edge the window grows at; an edge the
 * window only dropped items from asks for nothing, so a window within reach of both edges does not
 * trade one edge's page for the other's without end (`grownEdges`).
 */
function useEdges(
  scroller: RefObject<HTMLDivElement | null>,
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  loaders: { onLoadEarlier: () => void; onLoadLater: () => void },
  window: ShownWindow,
  onAtEnd: (atEnd: boolean) => void,
): void {
  const load = useEffectEvent((element: HTMLElement, edges = BOTH_EDGES) => {
    const reach = element.clientHeight * PREFETCH_VIEWPORTS;
    // The place in the list's layout: the element itself lags it while the virtualizer holds a
    // landed page's correction, so read from the element one page would ask for the next.
    const toStart = virtualizer.scrollOffset ?? 0;
    const toEnd = virtualizer.getDistanceFromEnd();
    if (edges.earlier && window.hasEarlier && toStart < reach) loaders.onLoadEarlier();
    if (edges.later && window.hasLater && toEnd < reach) loaders.onLoadLater();
  });
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const scrolled = () => {
      onAtEnd(standsAtEnd(element));
      load(element);
    };
    element.addEventListener("scroll", scrolled, { passive: true });
    return () => element.removeEventListener("scroll", scrolled);
  }, [scroller, onAtEnd]);
  const [grown, setGrown] = useState({ items: NO_ITEMS, edges: BOTH_EDGES });
  if (grown.items !== window.items)
    setGrown({ items: window.items, edges: grownEdges(grown.items, window.items) });
  useEffect(() => {
    const element = scroller.current;
    if (element !== null) load(element, grown.edges);
  }, [scroller, grown.edges]);
}

/**
 * Keeps the live end in view: a view that stands there goes to the end of whatever changes its
 * rows, the room the dock covers, or its own height, as when the window is resized. It goes there
 * in the commit or the frame of the change, before that paints. Rows that leave the view at the end,
 * such as a reply's new words before they are measured, ask for no scroll.
 *
 * It is judged by where the view stood before the change: the page that brings the live end lands
 * below a reader who had come to the end of the pages loaded, and leaves them where they read.
 */
function useEndInView(
  scroller: RefObject<HTMLDivElement | null>,
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  live: boolean,
  rows: readonly ConversationItem[],
  endRoom: number,
): void {
  const stood = useRef(live);
  const toEnd = useCallback(() => {
    if (stood.current) virtualizer.scrollToEnd();
  }, [virtualizer]);
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const observer = new ResizeObserver(() => toEnd());
    observer.observe(element);
    return () => observer.disconnect();
  }, [scroller, toEnd]);
  useLayoutEffect(() => toEnd(), [toEnd, endRoom]);
  useLayoutEffect(() => {
    if (!virtualizer.isAtEnd()) toEnd();
  }, [virtualizer, toEnd, rows]);
  // Last, so the effects above judge by where the view stood before their commit.
  useLayoutEffect(() => {
    stood.current = live;
  }, [live]);
}

/** Both edges of the window. */
const BOTH_EDGES: { readonly earlier: boolean; readonly later: boolean } = {
  earlier: true,
  later: true,
};
/** No items, as before the first window. */
const NO_ITEMS: readonly ConversationItem[] = [];

/**
 * The jump to the latest, which the reader asks for: it waits for `read` of the newest page, and
 * goes to the end in the commit that shows a window reaching the live end. A read that fails ends
 * the jump where the reader is.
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
    virtualizer.scrollToEnd();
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
 * When the list first shows: in the commit that first has its rows, which goes to their end; it then
 * fades in. A list placed while its view still arrives, or one that
 * continues a list already on screen, such as new work's first message, shows at once.
 */
function usePlacement(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  hasItems: boolean,
  continues: boolean,
  arriving: boolean,
): "now" | "arrive" | null {
  const [placed, setPlaced] = useState<"now" | "arrive" | null>(null);
  useLayoutEffect(() => {
    if (placed !== null || !hasItems) return;
    virtualizer.scrollToEnd();
    // `lervo:` marks time each step of opening a conversation for the interface harness.
    performance.mark("lervo:conversation-rows");
    performance.mark("lervo:conversation-placed");
    // Placed in the commit that first has its rows, after their mark above; placing it during
    // render would skip that mark.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPlaced(continues || arriving ? "now" : "arrive");
  }, [virtualizer, placed, hasItems, continues, arriving]);
  return placed;
}
