import type { ConversationItem } from "@lervo/session-host-contract";
import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { fromEndScroll, keepsView } from "./from-end";
import { useKeptPlace } from "./kept-place";
import {
  endScroll,
  followTurn,
  fromEnd,
  LIVE_END_PX,
  loadsLater,
  withinReachOfStart,
} from "./live-end";
import { readerInput } from "./reader-input";
import { estimatedRowHeight } from "./row-estimate";
import { measureRenderedRows } from "./row-height";
import { rowsAhead } from "./rows-ahead";
import { rowsInView } from "./rows-in-view";
import { useShownItems } from "./shown-rows";
import { useToggledLines } from "./toggled-lines";

/** A window of the conversation's items, and whether pages lie before or after it. */
interface ShownWindow {
  readonly items: readonly ConversationItem[];
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
}

/** The key of the conversation's first row. */
const FIRST_ROW = "first-row";
/** The most frames a list stays hidden while its measured height settles. */
const PLACE_FRAMES = 12;

/**
 * The conversation's virtualized list, following its live end (ADE motion, "Following the
 * stream"): only items near the viewport mount, and their heights are measured once per item. The
 * newest text stays in view until the user scrolls up, by however little; and pages load near
 * either edge. The list is `placed` once its measured height settles at the end, so its first
 * layout never shows.
 *
 * The browser keeps the reader's place for every change above the view (pli_39f42f88): the list
 * lays out from its end, its rows stand in normal flow between the room of the rows that are not
 * mounted, and the virtualizer counts them from the end (`fromEndScroll`). For a change below the
 * view, the view keeps the row the reader reads itself (`useKeptPlace`), since the WebKit the app
 * runs on has no scroll anchoring; a line the reader opens keeps its own edge (`useToggledLines`).
 * A window that ends before the live end keeps room under its rows only for the later items it let
 * go, whose heights the list knows; a later page the room cannot take whole lands once the reader
 * rests (`useKeptPlace`). The dock's room
 * stays as it was while the reader is away from the live end (`useDockRoom`). `virtualizer` counts
 * its items from the end: its index 0 is the newest item.
 */
export function useFollowLatest<W extends ShownWindow>(input: {
  scroller: RefObject<HTMLDivElement | null>;
  /** The window the list is to show, which a page that lands below the reader may wait out. */
  window: W;
  /** Shows the list at once, when the view continues one already on screen. */
  continues: boolean;
  /** Whether the view around the list still arrives, so a list placed now fades with it alone. */
  arriving: boolean;
  /** The floating dock's height, which the list keeps room for below its last item. */
  dockHeight: number;
  /** Counts the lines the user opened or closed in the list, which must not move the view. */
  toggles: number;
  /** Counts the lines among those the user opened, the only ones whose details push the end away. */
  opens: number;
  onLoadEarlier: () => void;
  onLoadLater: () => void;
}): {
  /**
   * The window the list shows, from which the rows read their items, turn lines, and end: a page
   * that waits for the reader's rest waits for all of them (`useKeptPlace`).
   */
  window: W;
  /** The items it shows, from its first whole turn (`useShownItems`), and how many come before. */
  shown: readonly ConversationItem[];
  behind: number;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  live: boolean;
  placed: "now" | "arrive" | null;
  follow: () => void;
  /** Reads the reader's scroll before each commit of the list (`BeforeCommit`). */
  before: () => void;
} {
  const { scroller } = input;
  /** The position the view last scrolled to itself, whose scroll event is not the user's. */
  const selfScrolled = useRef<number | null>(null);
  /** Whether the reader moved the view by a scroll the view has not heard yet (`useUserScroll`). */
  const unheardRef = useRef(() => false);
  const { holding, settled, opened, judge } = useToggledLines(
    input.toggles,
    input.opens,
    scroller,
    selfScrolled,
  );
  const [ahead] = useState(() => rowsAhead(rowsInView()));
  const [following, setFollowing] = useState(true);
  const live = following && !input.window.hasLater;
  const [scroll] = useState(fromEndScroll);
  const list = useRef<Virtualizer<HTMLDivElement, Element> | null>(null);
  const { window, room, before, waits } = useKeptPlace({
    scroller,
    selfScrolled,
    mode: live ? "live" : holding ? "toggling" : "reading",
    window: input.window,
    sizeOf: (item) => list.current?.itemSizeCache.get(item.itemId) ?? estimatedRowHeight(item),
    hear: (scrollTop) => {
      if (list.current === null) return;
      measureRenderedRows(list.current);
      scroll.hear(list.current, scrollTop);
    },
  });
  const { behind, shown: items } = useShownItems(window);
  const newest = useMemo(() => [...items].reverse(), [items]);
  const rangeExtractor = useMemo(() => ahead.rangeExtractor(newest), [ahead, newest]);
  const count = newest.length;
  // The interface does not use the React Compiler, so the virtualizer's unmemoizable functions
  // need no compiler support.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scroller.current,
    observeElementOffset: scroll.observeElementOffset,
    scrollToFn: scroll.scrollToFn,
    estimateSize: (index) => estimatedRowHeight(newest[index]),
    // The conversation's first item keeps one key, so the session's copy of the first message
    // replaces the stand-in of work just sent in place instead of mounting its row again.
    getItemKey: (index) =>
      index === count - 1 && !window.hasEarlier ? FIRST_ROW : (newest[index]?.itemId ?? index),
    overscan: 8,
    // Rows below the reader are laid out while they rest, not as they scroll to them.
    rangeExtractor,
    // Each row keeps its exact height; the virtualizer's own measure rounds it.
    measureElement: ahead.measureElement,
    // The virtualizer counts from the end, so the room under the rows comes first.
    paddingStart: room,
  });
  keepsView(virtualizer);
  list.current = virtualizer;
  const pages = { ...input, hasLater: window.hasLater, room, waits };
  const loaders = useRef(pages);
  loaders.current = pages;
  const last = items.at(-1);
  const lastLength = last !== undefined && "text" in last ? last.text.length : 0;
  const totalSize = virtualizer.getTotalSize();
  // A row this commit changed is known at its new height before the next input, so the room of
  // rows that unmount is their height as laid out.
  useLayoutEffect(() => measureRenderedRows(virtualizer));
  useFollowEnd({
    scroller,
    selfScrolled,
    unheardRef,
    live,
    lines: { holding, settled, opened, judge, toggles: input.toggles, opens: input.opens },
    grew: [items.length, lastLength, totalSize, input.dockHeight],
    setFollowing,
  });

  const placed = usePlacement({
    scroller,
    selfScrolled,
    hasItems: items.length > 0,
    continues: input.continues,
    arriving: input.arriving,
    live,
  });

  useUserScroll({ scroller, selfScrolled, unheardRef, loaders, setFollowing });
  // A page that lands can show no row, as one inside a turn longer than a page, whose rows show
  // once its start lands: the list keeps its height and hears no scroll, so a reader at its edge
  // waited there with no next page asked for (pli_39f42f88). The pages near the reader are asked for
  // whenever the window changes too, by the same reach as their scroll.
  useEffect(() => {
    const element = scroller.current;
    if (element !== null) loadWithinReach(element, loaders.current);
  }, [scroller, window.items]);

  return {
    window,
    shown: items,
    behind,
    virtualizer,
    live,
    placed,
    follow: () => setFollowing(true),
    before,
  };
}

/**
 * While following, the newest text stays in view as items arrive and heights are measured. Once a
 * line the user opened or closed settles, an opened line that leaves the end below the view means
 * the user is reading, and the view stops following until they return to the end.
 */
function useFollowEnd(input: {
  scroller: RefObject<HTMLDivElement | null>;
  /** The position the view last scrolled to itself, whose scroll event is not the user's. */
  selfScrolled: RefObject<number | null>;
  /** Whether the reader moved the view by a scroll the view has not heard yet. */
  unheardRef: RefObject<() => boolean>;
  live: boolean;
  /** The lines the user opened or closed, as `useToggledLines` tells them. */
  lines: {
    holding: boolean;
    settled: boolean;
    opened: boolean;
    judge: (toggles: number, opens: number) => void;
    toggles: number;
    opens: number;
  };
  /** What grows the list's end: its item count, the newest text's length, its size, the dock. */
  grew: readonly [number, number, number, number];
  setFollowing: (following: boolean) => void;
}): void {
  const { scroller, selfScrolled, unheardRef, live, setFollowing } = input;
  const { holding, settled, opened, judge, toggles, opens } = input.lines;
  const [count, length, size, dock] = input.grew;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    if (holding) {
      if (!settled) return;
      judge(toggles, opens);
      // Only opened details push the end away: text that arrived while the space moved grows the
      // end too, so a line only closed keeps following, and the next run follows that text to the
      // end.
      if (live && opened && fromEnd(element) > LIVE_END_PX) setFollowing(false);
      return;
    }
    // The browser reports a scroll in the next frame it renders, after this commit: a reader's move
    // up while the newest row grew was written back to the end before its scroll was heard, which
    // then counted as the view's own, so the reader never left (past-end scene, 150 of 150 steps;
    // 2026-12-16, pli_570049f8). That scroll decides; the next growth follows if it stays live.
    if (live && !unheardRef.current()) toEnd(element, selfScrolled);
  }, [
    scroller,
    selfScrolled,
    unheardRef,
    live,
    count,
    length,
    size,
    dock,
    holding,
    settled,
    opened,
    judge,
    toggles,
    opens,
    setFollowing,
  ]);
}

/**
 * When the list first shows: once its items are measured and it rests at its end, so the estimated
 * first layout and the scroll to the end never show; it then fades in. A list placed while its view
 * still arrives shows at once and fades on the view's clock alone, never again inside it. A list
 * that continues one already on screen, such as new work's first message, shows at once.
 */
function usePlacement(input: {
  scroller: RefObject<HTMLDivElement | null>;
  /** The position the view last scrolled to itself, whose scroll event is not the user's. */
  selfScrolled: RefObject<number | null>;
  hasItems: boolean;
  continues: boolean;
  arriving: boolean;
  live: boolean;
}): "now" | "arrive" | null {
  const { scroller, selfScrolled: selfScrolledRef, hasItems, continues } = input;
  const [placed, setPlaced] = useState<"now" | "arrive" | null>(null);
  // While it settles, the list follows the end only as long as the view is live, and is placed by
  // whether its view still arrives at that frame, not when settling began.
  const followEnd = useEffectEvent((element: HTMLDivElement) => {
    if (input.live) toEnd(element, selfScrolledRef);
  });
  const place = useEffectEvent(() => setPlaced(input.arriving ? "now" : "arrive"));
  useLayoutEffect(() => {
    if (placed !== null || !hasItems) return;
    // `lervo:` marks time each step of opening a conversation for the interface harness.
    performance.mark("lervo:conversation-rows");
    if (continues) {
      // A list that continues one on screen is placed in the commit that first has its rows,
      // after their mark above; placing it during render would skip that mark.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPlaced("now");
      return;
    }
    // Each frame follows the end until the measured height stops changing. The height at layout
    // counts as the first, so a list measured in its first commit is placed after one frame.
    let frames = 0;
    let previous = scroller.current?.scrollHeight ?? -1;
    let frame = 0;
    const settle = () => {
      const element = scroller.current;
      if (element === null) return;
      followEnd(element);
      frames += 1;
      if (element.scrollHeight === previous || frames >= PLACE_FRAMES) {
        performance.mark("lervo:conversation-placed");
        place();
      } else frame = requestAnimationFrame(settle);
      previous = element.scrollHeight;
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [scroller, placed, hasItems, continues]);
  return placed;
}

/**
 * Tells the user's scrolls from the view's own (ADE motion, "Following the stream"): only the
 * user leaves the live end, by moving up with a wheel, a key, or the scroll bar, by however
 * little; reaching the live end returns to it, whatever moved the view there. It also loads pages
 * near either edge.
 *
 * The view decides before the list hears the scroll. The virtualizer hears it at the scroller and
 * commits its new range at once, and that commit follows the end while the view is live: decided
 * after it, a reader's first wheel up from the live end into rows not measured yet was written back
 * to the end in the same event (popovers check, a 600 px wheel held at 0; 2026-12-15). So the view
 * hears the scroll on its way to the scroller, and the reader's leaving commits before the list's.
 */
function useUserScroll(input: {
  scroller: RefObject<HTMLDivElement | null>;
  /** The position the view last scrolled to itself, whose scroll event is not the user's. */
  selfScrolled: RefObject<number | null>;
  /** Set to tell whether the reader moved the view by a scroll not heard yet. */
  unheardRef: RefObject<() => boolean>;
  /**
   * The pages' loaders, whether the window ends before the live end, the room under the rows, and
   * whether a window given waits for the reader's rest.
   */
  loaders: RefObject<{
    onLoadEarlier: () => void;
    onLoadLater: () => void;
    hasLater: boolean;
    room: number;
    waits: boolean;
  }>;
  setFollowing: (following: boolean) => void;
}): void {
  const { scroller, selfScrolled, unheardRef, loaders, setFollowing } = input;
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const input = readerInput(element);
    let previousTop = element.scrollTop;
    unheardRef.current = () => input.recent() && element.scrollTop !== previousTop;
    // Only the user leaves the live end, by moving up with a wheel, a key, or the scroll bar, by
    // however little. Scrolls the view makes itself, such as following new text or correcting
    // measured heights, never count. The user returns to the live end by reaching it.
    const scrolled = (event: Event) => {
      if (event.target !== element) return;
      const top = element.scrollTop;
      const movedUp = top < previousTop;
      previousTop = top;
      const own = selfScrolled.current !== null && Math.abs(top - selfScrolled.current) < 1;
      selfScrolled.current = null;
      const byUser = !own && input.recent();
      const turn = followTurn(element, { byUser, movedUp, hasLater: loaders.current.hasLater });
      if (turn === "leave") flushSync(() => setFollowing(false));
      else if (turn === "return") setFollowing(true);
      loadWithinReach(element, loaders.current);
    };
    // A scroll does not bubble, but it passes the document on its way to the scroller.
    const root = element.ownerDocument;
    root.addEventListener("scroll", scrolled, { capture: true, passive: true });
    return () => {
      input.stop();
      unheardRef.current = () => false;
      root.removeEventListener("scroll", scrolled, { capture: true });
    };
  }, [scroller, selfScrolled, unheardRef, loaders, setFollowing]);
}

/** Asks for the page at each edge of the window the view is within reach of. */
function loadWithinReach(
  element: HTMLElement,
  loaders: { onLoadEarlier: () => void; onLoadLater: () => void; room: number; waits: boolean },
): void {
  // The next later page loads by the distance from the window's last row, above its room.
  if (loadsLater(element, loaders)) loaders.onLoadLater();
  if (withinReachOfStart(element)) loaders.onLoadEarlier();
}

/** Moves the view to the list's end, a scroll of the view's own that the user's scroll ignores. */
function toEnd(element: HTMLElement, selfScrolled: RefObject<number | null>): void {
  const end = endScroll(element);
  if (element.scrollTop === end) return;
  element.scrollTop = end;
  selfScrolled.current = end;
}
