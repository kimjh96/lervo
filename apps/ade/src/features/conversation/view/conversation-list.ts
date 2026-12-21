import type { ConversationItem } from "@lervo/session-host-contract";
import {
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
  useSyncExternalStore,
} from "react";

import { grownEdges } from "../model/grown-edges";
import { showsNothing } from "../model/shown-items";
import { distanceFromEnd, standsAtEnd } from "./live-end";
import { scrollStand } from "./scroll-stand";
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
 * How near the virtualizer's end the reader stands for its end anchor to keep them there: never.
 * The list counts from the live end, so the virtualizer's end is the top of the loaded rows, and
 * the scroller's range ran past its size there (1285 px against 1261.06 px in a 900 px view; what
 * fills the difference is not traced). Within that room each row that changed size moved the scroll
 * by its change without asking `movesWithRow`, and a line pressed at the top moved 264 px (Orin on
 * #1876 at c3e464181, pli_750bd8c7). The distance is never below 0, so the anchor's pin never holds;
 * its hold of the reader's row when the count changes stays.
 */
const NEVER_AT_VIRTUAL_END_PX = -1;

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
 * the virtualizer's own size adjustment, as it ships, moves their scroll by the same amount. A row
 * that lands below a reader who left the end is kept by the virtualizer's own anchor (`anchorTo`),
 * which holds the row in view where it stood when the newest rows changed. Every write is the
 * change from the offset the list last knew (`writesTheChange`), never an offset read before it.
 *
 * `endRoom` is the room under the newest row, which the dock covers; `startRoom` is the room above
 * the first row, where the earlier page's failure line stands.
 */
export function useConversationList<W extends ShownWindow>(input: {
  scroller: RefObject<HTMLDivElement | null>;
  window: W;
  /** The items whose rows show nothing, now or once they are over. */
  over: ReadonlySet<string>;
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
  const shownLater = useShownLater(window.hasLater);
  const live = atEnd && !window.hasLater && !shownLater;
  const standsAt = useEffectEvent((atLive: boolean) => input.onLiveEnd(atLive));
  const readBack = window.readBack === true;
  useEffect(() => {
    if (live === readBack) standsAt(live);
  }, [live, readBack]);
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
  // Where the scroll stands, in whole pixels from the end, and the part of the offset asked that it
  // cannot stand at.
  const [stand] = useState(scrollStand);
  // The interface does not use the React Compiler, so the virtualizer's unmemoizable functions
  // need no compiler support.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scroller.current,
    // A row that shows nothing is 0 px tall, so it stands as 0 px before it mounts too.
    estimateSize: (index) => {
      const item = shown[count - 1 - index];
      return item !== undefined && showsNothing(item, input.over) ? 0 : ESTIMATED_ROW_PX;
    },
    getItemKey,
    measureElement: measuredExactly,
    overscan: OVERSCAN_ROWS,
    // Rows render after the browser's frame, not inside it. A render forced inside the resize
    // observer's delivery mounts rows the observer can watch only from the next frame, and the
    // virtualizer skips its own measure while the reader scrolls: the frame painted those rows at
    // their size while the padding had already dropped their estimate, and every row in view
    // jumped 189 px for a frame as silent rows mounted (pli_750bd8c7). Rendered after the frame,
    // a row is laid out and measured in the next frame before it paints.
    useFlushSync: false,
    paddingStart: input.endRoom,
    paddingEnd: input.startRoom,
    // At the live end each new row shows where it lands; away from it, the row in view holds.
    anchorTo: live ? "start" : "end",
    // A row's change of size moves the scroll only as `movesWithRow` decides, not by the anchor's pin.
    scrollEndThreshold: NEVER_AT_VIRTUAL_END_PX,
    observeElementOffset: (instance, report) =>
      observeElementOffset(instance, (offset, scrolling) => report(stand.heard(offset), scrolling)),
    scrollToFn: (offset, { adjustments = 0, behavior }, instance) =>
      writesTheChange(instance.scrollElement, stand.asked(offset + adjustments), behavior),
  });
  // A row's change of size moves the scroll as `movesWithRow` decides for every measure, first or
  // again, in either direction, where the scroll stands once the virtualizer's offset is written:
  // a landing moves that offset before it writes the move. The virtualizer's own rule is made for a
  // list that grows toward its end: it moves the scroll for a row it measures again only when the
  // row stands wholly before the view, and not while the scroll runs back toward the row, which in
  // this list is the reader scrolling down to the live end.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) =>
    instance.scrollElement !== null &&
    stand.movesWith(
      item.start,
      instance.scrollOffset,
      instance.options.paddingStart,
      instance.scrollElement.scrollTop,
    );

  // Probe for pli_ba4e80e1, never merged: the scene reads the virtualizer only at a step whose row strayed.
  (globalThis as { __list?: unknown }).__list = virtualizer;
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
 * Writes a change of the list's offset as a change, never as an offset: the offset the list knew
 * can be older than the scroll, since WebKit's scrolling thread moves it under a wheel or trackpad
 * ahead of the page. An offset computed from the older one wrote over the reader's scroll: in the
 * installed app's WebKit under 5 ms of page work every 50 ms, rows jumped back by the write and the
 * reader lost 17 to 319 px of a 716 px scroll, while the same writes as changes kept all 716 px
 * (pli_750bd8c7). The offset counts from the end, so a change away from it scrolls up. The change
 * is in whole pixels, as the scroll stands (`scrollStand`).
 */
function writesTheChange(
  element: HTMLDivElement | null,
  change: number,
  behavior: ScrollBehavior | undefined,
): void {
  if (element === null || change === 0) return;
  element.scrollBy(behavior === undefined ? { top: -change } : { top: -change, behavior });
}

/**
 * Whether the view rests at the list's end, read where the scroll stands at each render and heard
 * at each scroll: the virtualizer renders again only when its range changes. Heard only at the
 * scroll's event, a frame after the scroll, an item that arrived between them landed as at the
 * live end under a reader who had already scrolled away: the agent's next reply landed in the task
 * of the reader's first step up and moved the row they held 20 px against their 60 px scroll (CI
 * run 50502034679, and every local run of that step, pli_750bd8c7). Each scroll asks for the page
 * at either edge the view is within reach of, so the page lands as the reader rests at the end of
 * what the view holds.
 */
function useAtEnd(
  scroller: RefObject<HTMLDivElement | null>,
  loaders: { onLoadEarlier: () => void; onLoadLater: () => void },
  window: ShownWindow,
): boolean {
  const load = useEffectEvent((element: HTMLElement, edges = BOTH_EDGES) => {
    const offset = distanceFromEnd(element.scrollTop);
    const reach = element.clientHeight * PREFETCH_VIEWPORTS;
    const toStart = element.scrollHeight - element.clientHeight - offset;
    if (edges.earlier && window.hasEarlier && toStart < reach) loaders.onLoadEarlier();
    if (edges.later && window.hasLater && offset < reach) loaders.onLoadLater();
  });
  // The scroll's subscription, made once: the scroller's ref object never changes.
  const [heard] = useState(() => (changed: () => void) => {
    const element = scroller.current;
    if (element === null) return () => undefined;
    element.addEventListener("scroll", changed, { passive: true });
    return () => element.removeEventListener("scroll", changed);
  });
  const atEnd = useSyncExternalStore(heard, () =>
    scroller.current === null ? true : standsAtEnd(scroller.current),
  );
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
  }, [scroller, grown.edges]);
  return atEnd;
}

/**
 * Whether the window the view showed before this commit had later pages. A commit that changes the
 * rows keeps the reader's row or follows the live end by the window the reader read before it: a
 * later page that brings the window to the live end lands under a reader resting at the end of the
 * loaded rows as under any reader away from the live end, with their row kept. Judged by the window
 * the page brought, that reader counted as following the live end, the page grew under them with no
 * scroll write, and the row they held moved by the page's height (103.9 px in the earlier-pages
 * scene at 6ad45f075, 439.9 px in a local probe of that landing; pli_750bd8c7). The view follows
 * the live end from the commit after, where the scroll then stands.
 */
function useShownLater(hasLater: boolean): boolean {
  const [shown, setShown] = useState(hasLater);
  // The value changes only once a commit has shown the window: set while rendering, React renders
  // again before it commits, and the commit that lands the page would judge by the new window.
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the commit before is the value
  useEffect(() => setShown(hasLater), [hasLater]);
  return shown;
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
