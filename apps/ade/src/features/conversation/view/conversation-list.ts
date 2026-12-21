import type { ConversationItem } from "@lervo/session-host-contract";
import {
  elementScroll,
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
 * (RoomMessageList.tsx, on the same library version): a scroller laid out from its end
 * (`column-reverse`), whose scroll is 0 at the end and negative above it, and a virtual list in
 * reverse, its index 0 the newest row. The virtualizer runs as it ships; only its offset is turned
 * around: it reads the scroll's distance from the end (`observeElementOffset`) and writes its
 * negative (`scrollToFn`). Nothing else corrects the scroll.
 *
 * `endRoom` is the room under the newest row, which the dock covers, counted as the list's start
 * padding as the reference counts its own.
 */
export function useConversationList<W extends ShownWindow>(input: {
  scroller: RefObject<HTMLDivElement | null>;
  window: W;
  /** The items whose rows show nothing, now or once they are over. */
  over: ReadonlySet<string>;
  endRoom: number;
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
    // A row that shows nothing is 0 px tall, so it stands as 0 px before it mounts too.
    estimateSize: (index) => {
      const item = shown[count - 1 - index];
      return item !== undefined && showsNothing(item, input.over) ? 0 : ESTIMATED_ROW_PX;
    },
    getItemKey,
    overscan: OVERSCAN_ROWS,
    paddingStart: input.endRoom,
    observeElementOffset: (instance, report) =>
      observeElementOffset(instance, (offset, scrolling) => report(Math.abs(offset), scrolling)),
    scrollToFn: (offset, options, instance) => elementScroll(-offset, options, instance),
  });
  const follow = useJump(virtualizer, window.hasLater);
  const placed = usePlacement(count > 0, input.continues, input.arriving);
  return { shown, behind, virtualizer, live, placed, follow };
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
