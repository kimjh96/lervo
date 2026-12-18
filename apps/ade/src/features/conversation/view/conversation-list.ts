import type { ConversationItem } from "@lervo/session-host-contract";
import {
  elementScroll,
  measureElement,
  observeElementOffset,
  observeElementRect,
  useVirtualizer,
  type Virtualizer,
} from "@tanstack/react-virtual";
import {
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { grownEdges } from "../model/grown-edges";
import { showsNothing } from "../model/shown-items";
import { type ReaderView, holdChanges } from "./held-window";
import { laterRoom } from "./later-room";
import { distanceFromEnd, standsAtEnd } from "./live-end";
import { rangeMeasuringAbove } from "./measure-above";
import { useShownItems } from "./shown-rows";

/** Where the virtualizer's view stands from the list's end, and how tall it is. */
function viewOf(virtual: Virtualizer<HTMLDivElement, Element>): { offset: number; view: number } {
  return { offset: virtual.scrollOffset ?? 0, view: virtual.scrollRect?.height ?? 0 };
}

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
 * No row that changes size writes the scroll. This Mac's WebKit has no scroll anchoring, so a list
 * that kept the reader's line by writing the scroll wrote it inside their own wheel and moved them
 * off the line they read (pli_3350f6cc). Rows below the reader hold still because the held window
 * keeps them as they were while the reader is away from the end (`useHeldWindow`), and the room of
 * those it drops for an earlier page (`laterRoom`); only a jump the reader asks for writes the
 * scroll.
 *
 * `endRoom` is the room under the newest row, which the dock covers; `startRoom` is the room above
 * the first row, where the earlier page's failure line stands.
 */
export function useConversationList<W extends ShownWindow>(input: {
  scroller: RefObject<HTMLDivElement | null>;
  window: W;
  /** The items that show nothing any more (`useOver`), whose rows stand at 0 px before measured. */
  over: ReadonlySet<string>;
  /** The rows the list owes the reader below its end (`Held.owed`), whose room it keeps. */
  owed: readonly ConversationItem[];
  /** Whether the list holds what it shows for the reader (`useHeldWindow`). */
  holding: boolean;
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
   * (`readBack`): away from it, the window drops none of its items until they stand there again.
   */
  onLiveEnd: (live: boolean) => void;
}): {
  /** The items the list shows, from its window's first whole turn, and how many come before. */
  shown: readonly ConversationItem[];
  behind: number;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  /** The view the rows render at, which tells each whether the list holds it (`holdsRow`). */
  reader: ReaderView;
  /** Whether the view stands at the conversation's live end. */
  live: boolean;
  placed: "now" | "arrive" | null;
  /** Goes to the end once `read` shows the newest page. */
  follow: (read: Promise<boolean>) => void;
} {
  const { scroller, window } = input;
  const { behind, shown } = useShownItems(window);
  const startsConversation = !window.hasEarlier;
  // The room of the rows the list owes the reader, as last measured (`laterRoom`).
  const [room, setRoom] = useState(0);
  // The view the rows last rendered at. The virtualizer renders only when the rows it mounts change,
  // so a scroll within them left each row judged at a view the reader had left: a reply across
  // their middle went on growing under it (pli_627f6466). A scroll or resize that changes whether
  // the list holds a mounted row renders the rows again, before the frame that paces the reply.
  const judged = useRef<ReaderView>({ holding: false, offset: 0, view: 0 });
  const [, rendered] = useReducer((count: number) => count + 1, 0);
  const judgeAgain = (virtual: Virtualizer<HTMLDivElement, Element>) => {
    const starts = virtual.getVirtualItems().map((row) => row.start);
    const now = { ...judged.current, ...viewOf(virtual) };
    if (holdChanges(judged.current, starts, now)) flushSync(rendered);
  };
  const atEnd = useAtEnd(scroller, input, window, room);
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
  // The rows of this window the list had not measured when it showed them (`rangeMeasuringAbove`).
  const unmeasured = useRef<{ shown: readonly ConversationItem[]; indices: number[] } | null>(null);
  const estimate = (item: ConversationItem | undefined) =>
    item === undefined || showsNothing(item, input.over) ? 0 : ESTIMATED_ROW_PX;
  // The interface does not use the React Compiler, so the virtualizer's unmemoizable functions
  // need no compiler support.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer: Virtualizer<HTMLDivElement, Element> = useVirtualizer({
    count,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => estimate(shown[count - 1 - index]),
    getItemKey,
    overscan: OVERSCAN_ROWS,
    // Each row mounts while it stands above the reader, so none is first measured below them.
    rangeExtractor: (range): number[] => {
      const sizes = virtualizer.itemSizeCache;
      if (unmeasured.current?.shown !== shown) {
        const indices = [];
        for (let index = 0; index < count; index += 1)
          if (!sizes.has(getItemKey(index))) indices.push(index);
        unmeasured.current = { shown, indices };
      }
      return rangeMeasuringAbove(range, unmeasured.current.indices, (index) =>
        sizes.has(getItemKey(index)),
      );
    },
    paddingStart: input.endRoom + room,
    paddingEnd: input.startRoom,
    // A row is measured as the browser lays it out, in fractions of a pixel, so the room the
    // padding keeps for rows not mounted matches the rows the browser lays out.
    measureElement: (element, entry, instance) => {
      const box = entry?.borderBoxSize[0];
      return box === undefined ? measureElement(element, entry, instance) : box.blockSize;
    },
    observeElementOffset: (virtual, report) =>
      observeElementOffset(virtual, (offset, scrolling) => {
        report(distanceFromEnd(offset), scrolling);
        judgeAgain(virtual);
      }),
    observeElementRect: (virtual, report) =>
      observeElementRect(virtual, (rect) => {
        report(rect);
        judgeAgain(virtual);
      }),
    // Only a jump the reader asks for writes the scroll (`useJump`, a question's row); a size
    // adjustment never does (`shouldAdjustScrollPositionOnItemSizeChange`).
    scrollToFn: (offset, { behavior }, virtual) =>
      elementScroll(-offset, behavior === undefined ? {} : { behavior }, virtual),
  });

  // The list writes no scroll for a row that changes size: the browser lays the rows out from the
  // end, which keeps the reader's line for every change above it, and the held window keeps the
  // rows below them as they were (`useHeldWindow`), each measured while it stood above them. Each
  // write landed inside the reader's own scroll and moved them off the line they read
  // (pli_3350f6cc). Set as the virtualizer documents it, on the instance.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;
  // Rendered again before it commits, so the rows the window drops leave their room in that commit.
  const owedRoom = laterRoom(
    input.owed,
    (item) => virtualizer.itemSizeCache.get(item.itemId) ?? estimate(item),
  );
  if (owedRoom !== room) setRoom(owedRoom);
  const follow = useJump(virtualizer, window.hasLater);
  const placed = usePlacement(count > 0, input.continues, input.arriving);
  const reader: ReaderView = { holding: input.holding, ...viewOf(virtualizer) };
  useLayoutEffect(() => {
    judged.current = reader;
  });
  return { shown, behind, virtualizer, reader, live, placed, follow };
}

/**
 * Whether the view rests at the list's end, heard at each scroll: the virtualizer renders again
 * only when its range changes. Each scroll asks for the page at either edge the view is within
 * reach of, so the page lands as the reader rests at the end of what the view holds; the later
 * edge stands above the room of the rows the list owes (`laterRoom`). The window drops none of the
 * rows the reader reads while they are away from the live end (`readBack`): the earlier pages they
 * read drop the rows below them, whose room the list keeps. Asking for none while the view held
 * stopped reading down (c6eafbb25, de0b7d06e, e21650013): the window, not the list, keeps the
 * reader's rows.
 */
function useAtEnd(
  scroller: RefObject<HTMLDivElement | null>,
  loaders: { onLoadEarlier: () => void; onLoadLater: () => void },
  window: ShownWindow,
  room: number,
): boolean {
  const [atEnd, setAtEnd] = useState(true);
  const load = useEffectEvent((element: HTMLElement, edges = BOTH_EDGES) => {
    const offset = distanceFromEnd(element.scrollTop);
    const reach = element.clientHeight * PREFETCH_VIEWPORTS;
    const toStart = element.scrollHeight - element.clientHeight - offset;
    if (edges.earlier && window.hasEarlier && toStart < reach) loaders.onLoadEarlier();
    if (edges.later && window.hasLater && offset - room < reach) loaders.onLoadLater();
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
