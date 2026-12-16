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
import { showsNothing } from "../model/shown-items";
import { landedBelow } from "./landed-below";
import { standsAtEnd } from "./live-end";
import { measuredBelow, type RowKey } from "./measured-below";
import { useHeldRow, useOwnScroll } from "./own-scroll";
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
  /** The items that show nothing any more (`useOver`), whose rows stand at 0 px before measured. */
  over: ReadonlySet<string>;
  endRoom: number;
  startRoom: number;
  /** Shows the list at once, when the view continues one already on screen. */
  continues: boolean;
  /** Whether the view around the list still arrives, so a list placed now fades with it alone. */
  arriving: boolean;
  /**
   * Whether the window dropped items the view still holds for the reader (`useHeldWindow`): the
   * list asks for no further later page until the hold lets go.
   */
  dropped: boolean;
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
  const own = useOwnScroll();
  useHeldRow(scroller, own.adjust);
  // The conversation's first item keeps one key, so the session's copy of the first message
  // replaces the stand-in of work just sent in place instead of mounting its row again.
  const getItemKey = useCallback(
    (index: number) => {
      const at = count - 1 - index;
      return at === 0 && startsConversation ? FIRST_ROW : (shown[at]?.itemId ?? index);
    },
    [shown, count, startsConversation],
  );
  // The virtualizer, the same instance every render, for the rows it mounts, which it is not given.
  const instance = useRef<Virtualizer<HTMLDivElement, Element> | null>(null);
  // The rows measured once: the virtualizer keeps only sizes that differ from the estimate, so a
  // row that shows nothing, estimated at its 0 px, looked unmeasured on every rest.
  const measured = useRef(new Set<RowKey>());
  // The interface does not use the React Compiler, so the virtualizer's unmemoizable functions
  // need no compiler support.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => {
      const item = shown[count - 1 - index];
      if (index < below || item === undefined || showsNothing(item, input.over)) return 0;
      return ESTIMATED_ROW_PX;
    },
    getItemKey,
    overscan: OVERSCAN_ROWS,
    rangeExtractor: measuredBelow(instance, measured),
    paddingStart: input.endRoom,
    paddingEnd: input.startRoom,
    // The virtualizer rounds a measured row to whole pixels, so its adjustments summed to a pixel
    // more or less than the rows moved; a row is measured as the browser lays it out instead.
    measureElement: (element, entry, instance) => {
      const box = entry?.borderBoxSize[0];
      measured.current.add(getItemKey(Number(element.getAttribute("data-index"))));
      return box === undefined ? measureElement(element, entry, instance) : box.blockSize;
    },
    // The scroll a write of the list's own brings back is not the reader's (`OwnScroll.heard`).
    observeElementOffset: (virtual, report) =>
      observeElementOffset(virtual, (offset, scrolling) => {
        const element = virtual.scrollElement;
        const ours = element !== null && own.heard(element);
        report(Math.abs(offset), scrolling && ours ? virtual.isScrolling : scrolling);
      }),
    scrollToFn: (offset, { adjustments = 0, ...options }, virtual) => {
      if (adjustments !== 0) own.adjust(virtual.scrollElement, adjustments, options);
      else {
        own.writes(-offset);
        elementScroll(-offset, options, virtual);
      }
    },
  });

  instance.current = virtualizer;
  // A row that landed below the reader stands below them even at the window's end, where the
  // virtualizer's own rule lets the end grow; set as the virtualizer documents it, on the instance.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) =>
    item.index < below || standsBelowView(item, instance);
  const follow = useJump(virtualizer, window.hasLater);
  const placed = usePlacement(count > 0, input.continues, input.arriving);
  return { shown, behind, virtualizer, live, placed, follow };
}

/**
 * Whether a row that is measured or changes stands below the view, counted from the end: the
 * virtualizer's own rule. A row measured the first time moves the view when it starts below it; a
 * row measured again only when it ends below it and the reader does not scroll away from the end,
 * as a reply streaming across the view's bottom grows below what they read.
 */
function standsBelowView(item: VirtualItem, instance: Virtualizer<HTMLDivElement, Element>) {
  const offset = instance.scrollOffset ?? 0;
  if (!instance.itemSizeCache.has(item.key)) return item.start < offset;
  return item.end <= offset && instance.scrollDirection !== "backward";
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
 * view is within reach of. Once a later page taken while the view holds what it shows has
 * dropped rows it holds, the list asks for no further one: each page dropped the window's oldest
 * items, so after six the window shared no item with the rows held and the reader's 600 rows gave
 * way to it whole (Bora, pli_43a1ff3a). Until then it asks ahead, so the page lands as the reader
 * rests at the end of what the view holds. Asking for none while it held stopped reading down
 * (c6eafbb25), and so did asking for none while any item waited below: the agent's own items
 * arrive there as the reader reads (de0b7d06e).
 */
function useAtEnd(
  scroller: RefObject<HTMLDivElement | null>,
  loaders: { dropped: boolean; onLoadEarlier: () => void; onLoadLater: () => void },
  window: ShownWindow,
): boolean {
  const [atEnd, setAtEnd] = useState(true);
  const load = useEffectEvent((element: HTMLElement) => {
    const offset = Math.abs(element.scrollTop);
    const reach = element.clientHeight * PREFETCH_VIEWPORTS;
    const toStart = element.scrollHeight - element.clientHeight - offset;
    if (window.hasEarlier && toStart < reach) loaders.onLoadEarlier();
    if (window.hasLater && !loaders.dropped && offset < reach) loaders.onLoadLater();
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
  // scroll, so the pages within reach are asked for whenever the window changes, or the hold lets
  // go, too.
  useEffect(() => {
    const element = scroller.current;
    if (element !== null) load(element);
  }, [scroller, window.items, loaders.dropped]);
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
