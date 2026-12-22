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
/** How many viewports from either edge the next page loads, so it lands out of sight. */
const PREFETCH_VIEWPORTS = 1.5;

/**
 * The conversation's virtualized list, built on the principle of the owner's reference chat list
 * (RoomMessageList.tsx): a scroller laid out from its end (`column-reverse`), whose scroll is 0 at
 * the end and negative above it, and a virtual list in reverse, its index 0 the newest row. The
 * virtualizer reads the scroll's distance from the end (`observeElementOffset`) and writes its
 * negative (`scrollToFn`).
 *
 * The scroll is written only for an action of the reader: the jump to the latest, a message they
 * send, and a question they ask to see (`useJump`, `Conversation`). Nothing else writes it: not a
 * row that is measured or changes size (`shouldAdjustScrollPositionOnItemSizeChange`), not a page
 * that lands, and not a row that arrives. Where the reader stands is what the browser's layout from
 * the end makes of each change: rows above them and earlier pages land above, and at the end each
 * new row and each streamed line grow into view.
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
  const live = useAtEnd(scroller, input, window) && !window.hasLater;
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
    paddingEnd: input.startRoom,
    // A row is measured as the browser lays it out, to the fraction of a pixel, so the padding that
    // stands for the rows not mounted is as tall as those rows were.
    measureElement: (element, entry, instance) => {
      const box = entry?.borderBoxSize[0];
      return box === undefined ? measureElement(element, entry, instance) : box.blockSize;
    },
    observeElementOffset: (instance, report) =>
      observeElementOffset(instance, (offset, scrolling) =>
        report(distanceFromEnd(offset), scrolling),
      ),
    scrollToFn: (offset, { behavior }, instance) =>
      elementScroll(-offset, behavior === undefined ? {} : { behavior }, instance),
  });
  // A row that changes size never writes the scroll. Set on the instance, as the virtualizer
  // documents it.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;
  const follow = useJump(virtualizer, window.hasLater);
  const placed = usePlacement(count > 0, input.continues, input.arriving);
  return { shown, behind, virtualizer, live, placed, follow };
}

/**
 * Whether the view rests at the list's end, heard at each scroll. Each scroll also asks for the
 * page at either edge the view is within reach of. A page that lands can show no row, as one inside
 * a turn longer than a page, so the list asks again at each edge the window grows at; an edge the
 * window only dropped items from asks for nothing, so a window within reach of both edges does not
 * trade one edge's page for the other's without end (`grownEdges`).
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
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const scrolled = () => {
      setAtEnd(standsAtEnd(element));
      load(element);
    };
    element.addEventListener("scroll", scrolled, { passive: true });
    return () => element.removeEventListener("scroll", scrolled);
  }, [scroller]);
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
