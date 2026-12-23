import type { ConversationItem } from "@lervo/session-host-contract";
import {
  type elementScroll,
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
import { useDockRoom } from "./dock-room";
import { judgeHeight } from "./first-height";
import { measureNow, useGrowthInFrame } from "./growth-in-frame";
import { END_PX, standsAtEnd } from "./live-end";
import { useMeasuredAbove } from "./measure-above";
import { estimatedRowHeight } from "./row-estimate";
import { rowRoom } from "./row-marks";
import { firstInFlow } from "./rows-to-mount";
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
  /** The items before which the speaker changes, whose rows name who speaks. */
  changes: ReadonlySet<string>;
  startRoom: number;
  /** What floats over the list's end, such as the reply card. */
  dock: RefObject<HTMLElement | null>;
  /** Shows the list at once, when the view continues one already on screen. */
  continues: boolean;
  /** Whether the view around the list still arrives, so a list placed now fades with it alone. */
  arriving: boolean;
  /** Writes the scroll, and notes how far, for the record of the view's moves. */
  scrollTo: typeof elementScroll;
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
  /** The rows to mount, and the index the rows in view flow from; those before are measured aside. */
  rows: readonly VirtualItem[];
  flowFrom: number;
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
  const growth = useGrowthInFrame(live);
  const above = useMeasuredAbove(
    live,
    count,
    getItemKey,
    (index) => rowRoom(window.items, index + behind, input.over, input.changes),
    (index) => measureNow(virtualizer, index),
  );
  // The interface does not use the React Compiler, so the virtualizer's unmemoizable functions
  // need no compiler support.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer<HTMLDivElement, Element>({
    count,
    rangeExtractor: above.rangeExtractor,
    getScrollElement: () => scroller.current,
    scrollToFn: input.scrollTo,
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
    ...growth,
    measureElement: (element, entry, list) => {
      judgeHeight(list, element);
      above.measured(list.indexFromElement(element));
      return growth.measureElement(element, entry, list);
    },
  });
  const standsAt = useEffectEvent((atLive: boolean) => input.onLiveEnd(atLive));
  const readBack = window.readBack === true;
  useEffect(() => {
    if (live === readBack) standsAt(live);
  }, [live, readBack]);
  const follow = useJump(virtualizer, window.hasLater, setAtEnd);
  const settled = useEndInView(scroller, virtualizer, !window.hasLater, shown, endRoom, setAtEnd);
  useLayoutEffect(() => {
    above.committed(settled ? virtualizer.itemSizeCache : null, virtualizer.getVirtualItems());
  });
  const placed = usePlacement(count > 0, settled, input.continues, input.arriving);
  useEdges(scroller, virtualizer, input, window, settled);
  const rows = virtualizer.getVirtualItems();
  const flowFrom = firstInFlow(virtualizer.range, OVERSCAN_ROWS);
  return { shown, behind, virtualizer, rows, flowFrom, live, placed, follow };
}

/**
 * Asks at each scroll for the page at either edge the view is within reach of. A page that lands can
 * show no row, as one inside a turn longer than a page, so the list asks again at each edge the
 * window grows at; an edge the window only dropped items from asks for nothing, so a window within
 * reach of both edges does not trade one edge's page for the other's without end (`grownEdges`).
 *
 * It asks only once the list has settled at its end. Until then its offset is the top it starts at,
 * and each opening loaded an earlier page that nobody had scrolled to.
 */
function useEdges(
  scroller: RefObject<HTMLDivElement | null>,
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  loaders: { onLoadEarlier: () => void; onLoadLater: () => void },
  window: ShownWindow,
  settled: boolean,
): void {
  const load = useEffectEvent((element: HTMLElement, edges = BOTH_EDGES) => {
    if (!settled) return;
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
    const scrolled = () => load(element);
    element.addEventListener("scroll", scrolled, { passive: true });
    return () => element.removeEventListener("scroll", scrolled);
  }, [scroller]);
  const [grown, setGrown] = useState({ items: NO_ITEMS, edges: BOTH_EDGES });
  if (grown.items !== window.items)
    setGrown({ items: window.items, edges: grownEdges(grown.items, window.items) });
  useEffect(() => {
    const element = scroller.current;
    if (element !== null) load(element, grown.edges);
  }, [scroller, grown.edges, settled]);
}

/**
 * Keeps the live end in view: a view that stands there goes to the end of whatever changes its
 * rows, the room the dock covers, or its own height, as when the window is resized. It goes there
 * in the commit or the frame of the change, before that paints. A change that leaves the list as
 * long as it was, such as a reply's new words before they are measured, asks for no scroll; the
 * growth does once it is measured. The virtualizer follows that by as much as the row grew, but a
 * scroll rests on whole pixels and a line has a fraction of one, so a reply that grew a line at a
 * time fell behind by each fraction until the view no longer stood at the end (pli_d0c17226).
 *
 * It is judged by where the element stood just before the change, against the list laid out then.
 * The page that brings the live end lands below a reader who had come to the end of the pages
 * loaded, and leaves them where they read. A scroll moves the element before its event is heard, so
 * judged by the last event, a reply that grew each frame took every scroll up back to the end.
 *
 * It also tells at each scroll whether the view stands at the end, by the same judgment: a reader
 * leaves the end by scrolling away from it, never by rows that grew under them. Rows measured as a
 * conversation opens made the list longer before the view followed, and the scroll heard between
 * showed "Jump to latest" at the end for about 0.2 s (pli_9713a311).
 *
 * Returns whether the list has settled: the virtualizer has the rows at the end measured and the
 * view at the end they make (`showsItsEnd`), which takes it a few frames from the first rows'
 * estimates. Until then every change goes to the end and no scroll is the reader's. A reader who
 * takes the scroll over meanwhile settles it where they are.
 *
 * It is read at each commit, not only told by the virtualizer: that answers once the end has held
 * still for two frames, so a conversation opened on a reply that grew each frame stayed hidden for
 * as long as the reply grew (pli_4b6e6082).
 */
function useEndInView(
  scroller: RefObject<HTMLDivElement | null>,
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  reachesEnd: boolean,
  rows: readonly ConversationItem[],
  endRoom: number,
  onAtEnd: (atEnd: boolean) => void,
): boolean {
  const [settled, setSettled] = useState(false);
  const length = virtualizer.getTotalSize();
  /**
   * The list as last laid out: the length that commit gave it, not one that rows measured since
   * then make, and the end the view last had to stand at, which is the farthest its element
   * scrolled at the height the observer last answered. A commit can come
   * between a new height and the observer's word of it, or between a row's growth and the
   * virtualizer's following it, and the end there is one the view has not gone to yet.
   */
  const laidOut = useRef({ length: 0, end: 0 });
  const heard = useRef(0);
  const stood = useRef(true);
  const rests = useCallback(
    (element: HTMLElement) =>
      standsAtEnd(element.scrollTop, Math.min(laidOut.current.end, endOf(element))),
    [],
  );
  const goes = useRef(0);
  const goToEnd = useCallback(() => {
    goes.current += 1;
    const go = goes.current;
    // One that a later one replaced has settled nothing, nor has one made before any row.
    const onSettled = () => {
      if (go === goes.current && virtualizer.options.count > 0) setSettled(true);
    };
    virtualizer.scrollToEnd({ onSettled });
  }, [virtualizer]);
  const changed = useEffectEvent(() => {
    const longer = virtualizer.getTotalSize() !== laidOut.current.length;
    if (!settled || (stood.current && longer)) goToEnd();
  });
  useLayoutEffect(() => {
    if (scroller.current !== null) changed();
  }, [scroller, rows, endRoom, length]);
  useEffect(() => {
    const element = scroller.current;
    if (element === null || !settled) return;
    const scrolled = () => onAtEnd(rests(element));
    scrolled();
    element.addEventListener("scroll", scrolled, { passive: true });
    return () => element.removeEventListener("scroll", scrolled);
  }, [scroller, rests, onAtEnd, settled]);
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const observer = new ResizeObserver(() => {
      if (reachesEnd && rests(element)) goToEnd();
      heard.current = element.clientHeight;
      laidOut.current.end = endOf(element);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [scroller, goToEnd, rests, reachesEnd]);
  // Read from the layout each commit made, so the list shows before that commit paints.
  const laid = useEffectEvent((element: HTMLElement) => {
    if (!settled && showsItsEnd(virtualizer, element)) setSettled(true);
  });
  useLayoutEffect(() => {
    // Only a commit's layout tells it, and it settles once.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (scroller.current !== null) laid(scroller.current);
  });
  // Last, and after every commit, so the effects above judge by the layout before theirs.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const end = element.scrollHeight - heard.current;
    const behind = stood.current && !standsAtEnd(element.scrollTop, end);
    laidOut.current = {
      length,
      end: behind ? Math.min(laidOut.current.end, end) : end,
    };
    // A cleanup runs before the next commit's refs and effects, so before anything there scrolls.
    return () => {
      stood.current = reachesEnd && rests(element);
    };
  });
  return settled;
}

/**
 * Whether the view shows the list's end as it is: at the end of the length the list knows now, with
 * the rows from the view's top to the last one mounted and measured, so none stands at an estimate.
 */
function showsItsEnd(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  element: HTMLElement,
): boolean {
  const rows = virtualizer.getVirtualItems();
  const first = rows[0];
  return (
    first !== undefined &&
    (first.index === 0 || first.start <= element.scrollTop) &&
    rows.at(-1)?.index === virtualizer.options.count - 1 &&
    rows.every(({ key }) => virtualizer.itemSizeCache.has(key)) &&
    standsAtEnd(element.scrollTop, virtualizer.getTotalSize() - element.clientHeight)
  );
}

/** The farthest an element scrolls. */
const endOf = (element: HTMLElement) => element.scrollHeight - element.clientHeight;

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
 *
 * The reader stands at the end from that commit, and the jump says so there. Heard only at the
 * scroll's own event, a frame later, a window full of what they had read back took no message that
 * came between, so the one they had just sent stayed out of view (pli_9713a311).
 */
function useJump(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  hasLater: boolean,
  onAtEnd: (atEnd: boolean) => void,
): (read: Promise<boolean>) => void {
  const [jumps, setJumps] = useState(0);
  const waiting = useRef(false);
  useLayoutEffect(() => {
    if (!waiting.current || hasLater) return;
    waiting.current = false;
    virtualizer.scrollToEnd();
    onAtEnd(true);
  }, [virtualizer, jumps, hasLater, onAtEnd]);
  return useCallback((read: Promise<boolean>) => {
    waiting.current = true;
    setJumps((jumped) => jumped + 1);
    void read.then((reaches) => {
      if (!reaches) waiting.current = false;
    });
  }, []);
}

/**
 * When the list first shows: once it has settled at its end, so no frame shows its rows on the way
 * there; it then fades in. A list placed while its view still arrives shows at once, and fades with
 * it alone. One that continues a list already on screen, such as new work's first message, shows in
 * the commit that first has its rows.
 */
function usePlacement(
  hasItems: boolean,
  settled: boolean,
  continues: boolean,
  arriving: boolean,
): "now" | "arrive" | null {
  const [placed, setPlaced] = useState<"now" | "arrive" | null>(null);
  // `lervo:` marks time each step of opening a conversation for the interface harness.
  useLayoutEffect(() => {
    if (hasItems) performance.mark("lervo:conversation-rows");
  }, [hasItems]);
  useLayoutEffect(() => {
    if (placed !== null || !hasItems || !(continues || settled)) return;
    performance.mark("lervo:conversation-placed");
    // Placed after its mark above; placing it during render would skip that mark.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPlaced(continues || arriving ? "now" : "arrive");
  }, [placed, hasItems, settled, continues, arriving]);
  return placed;
}
