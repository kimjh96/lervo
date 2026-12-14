import type { ConversationItem } from "@lervo/session-host-contract";
import { onItsWay } from "@lervo/ui";
import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import {
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { droppedRoom } from "./dropped-room";
import { fromEndScroll, keepsView } from "./from-end";
import { atLiveEnd, fromEnd, LIVE_END_PX, PREFETCH_VIEWPORTS } from "./live-end";
import { readerInput } from "./reader-input";
import { estimatedRowHeight } from "./row-estimate";
import { measureRenderedRows } from "./row-height";
import { rowsAhead } from "./rows-ahead";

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
 * Only the browser keeps the reader's place: the list lays out from its end, its rows stand in
 * normal flow between the room of the rows that are not mounted, and the virtualizer counts them
 * from the end (`fromEndScroll`), so nothing above the view moves the reader's rows and the view
 * writes no scroll to keep them. Below the view, the window holds what changes until the reader
 * returns to the live end (`useHeldWindow`), a dropped page leaves its room (`droppedRoom`), and
 * the dock's room stays as it was (`useDockRoom`). `virtualizer` counts its items from the end:
 * its index 0 is the newest item.
 */
export function useFollowLatest(input: {
  scroller: RefObject<HTMLDivElement | null>;
  items: readonly ConversationItem[];
  hasEarlier: boolean;
  hasLater: boolean;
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
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  live: boolean;
  placed: "now" | "arrive" | null;
  follow: () => void;
} {
  const { scroller } = input;
  /** The position the view last scrolled to itself, whose scroll event is not the user's. */
  const selfScrolled = useRef<number | null>(null);
  const { holding, settled, opened, judge } = useToggledLines(
    input.toggles,
    input.opens,
    scroller,
    selfScrolled,
  );
  const [ahead] = useState(rowsAhead);
  const [dropped] = useState(droppedRoom);
  const newest = useMemo(() => [...input.items].reverse(), [input.items]);
  const rangeExtractor = useMemo(() => ahead.rangeExtractor(newest), [ahead, newest]);
  const count = newest.length;
  // The interface does not use the React Compiler, so the virtualizer's unmemoizable functions
  // need no compiler support.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scroller.current,
    ...fromEndScroll,
    estimateSize: (index) => estimatedRowHeight(newest[index]),
    // The conversation's first item keeps one key, so the session's copy of the first message
    // replaces the stand-in of work just sent in place instead of mounting its row again.
    getItemKey: (index) =>
      index === count - 1 && !input.hasEarlier ? FIRST_ROW : (newest[index]?.itemId ?? index),
    overscan: 8,
    // Rows below the reader are laid out while they rest, not as they scroll to them.
    rangeExtractor,
    // Each row keeps its exact height; the virtualizer's own measure rounds it.
    measureElement: ahead.measureElement,
    // The newest items the window dropped below the reader keep their room under the rows.
    paddingStart: dropped.room(input.items, input.hasLater),
  });
  keepsView(virtualizer);
  useLayoutEffect(
    () => dropped.measuredBy((item) => virtualizer.itemSizeCache.get(item.itemId)),
    [dropped, virtualizer],
  );
  const room = virtualizer.options.paddingStart;
  const loaders = useRef({ ...input, room });
  loaders.current = { ...input, room };
  const [following, setFollowing] = useState(true);
  const live = following && !input.hasLater;
  const last = input.items.at(-1);
  const lastLength = last !== undefined && "text" in last ? last.text.length : 0;
  const totalSize = virtualizer.getTotalSize();
  // A row this commit changed is known at its new height before the next input, so the room of
  // rows that unmount is their height as laid out.
  useLayoutEffect(() => measureRenderedRows(virtualizer));
  // While following, the newest text stays in view as items arrive and heights are measured.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    if (holding) {
      if (!settled) return;
      judge(input.toggles, input.opens);
      // An opened line that leaves the end below the view means the user is reading, and the view
      // stops following until they return to the end. Only opened details push the end away: text
      // that arrived while the space moved grows the end too, so a line only closed keeps
      // following, and the next run follows that text to the end.
      if (live && opened && fromEnd(element) > LIVE_END_PX) setFollowing(false);
      return;
    }
    if (live) toEnd(element, selfScrolled);
  }, [
    scroller,
    live,
    input.items.length,
    lastLength,
    totalSize,
    input.dockHeight,
    holding,
    settled,
    opened,
    judge,
    input.toggles,
    input.opens,
  ]);

  const placed = usePlacement({
    scroller,
    selfScrolled,
    hasItems: input.items.length > 0,
    continues: input.continues,
    arriving: input.arriving,
    live,
  });

  useUserScroll({ scroller, selfScrolled, loaders, setFollowing });

  return { virtualizer, live, placed, follow: () => setFollowing(true) };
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
 * The lines the user opened or closed in the list (`toggles`), which must not move the view: a
 * line is `holding` from its toggle until the view `judge`s where it left the end, which it does
 * once the line's space has `settled`. `opened` says whether any of those toggles since the last
 * judgment opened a line (`opens`).
 */
function useToggledLines(
  toggles: number,
  opens: number,
  scroller: RefObject<HTMLDivElement | null>,
  /** The position the view last scrolled to itself, whose scroll event is not the user's. */
  selfScrolled: RefObject<number | null>,
): {
  holding: boolean;
  settled: boolean;
  opened: boolean;
  judge: (toggles: number, opens: number) => void;
} {
  /** The counts of toggled and opened lines the view last judged. */
  const [judged, setJudged] = useState({ toggles: 0, opens: 0 });
  /** The count of opened or closed lines whose spaces last settled. */
  const [settled, setSettled] = useState(0);

  // A line the user opens or closes stays under the pointer. Its space opens over the `enter`
  // duration, and its first frames grow less than the live end's 4 px, so the view judges where
  // the line left the end only once that space settles. Judging on the first frame kept a line
  // opened at the end following it, so the line slid up the whole way (2026-12-07). Without a
  // moving space, as under reduced motion, the line's height is measured within two frames.
  //
  // The list lays out from its end, so a line's space opening in view moves everything above it
  // up, the line's own title too. Until the space settles, the view keeps its distance from the
  // list's start instead, in the layout of each step of the space: the one scroll the view writes
  // for the reader, for a move they made themselves.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (toggles === 0 || element === null) return;
    let current = true;
    const fromStart = element.scrollTop + element.scrollHeight;
    const keep = new ResizeObserver(() => {
      const top = fromStart - element.scrollHeight;
      if (Math.abs(top - element.scrollTop) < 1) return;
      element.scrollTop = top;
      selfScrolled.current = element.scrollTop;
    });
    for (const child of element.children) keep.observe(child);
    const settle = () => {
      keep.disconnect();
      if (current) setSettled(toggles);
    };
    // A space's animation finishes as a frame starts, before that frame lays out the space's
    // final height, so the keep lasts into the next frame. Let go when the animation finished,
    // it missed that last step, and the line moved by it (41 px in WebKit).
    let frame = 0;
    const afterLayout = () =>
      (frame = requestAnimationFrame(() => (frame = requestAnimationFrame(settle))));
    const spaces = movingSpaces(element);
    if (spaces.length > 0)
      void Promise.all(spaces.map((space) => space.finished.catch(() => undefined))).then(() => {
        if (current) afterLayout();
      });
    else afterLayout();
    return () => {
      current = false;
      keep.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [toggles, scroller, selfScrolled]);

  return {
    holding: toggles !== judged.toggles,
    settled: settled === toggles,
    opened: opens !== judged.opens,
    judge: useCallback((toggles: number, opens: number) => setJudged({ toggles, opens }), []),
  };
}

/**
 * The spaces moving in the list as this commit lays out: each element whose height a Web Animation
 * moves (`moveSpace`), such as a tool line's details opening, including one still held until its
 * first frame. A runtime without Web Animations has none.
 */
function movingSpaces(element: HTMLElement | null): readonly Animation[] {
  if (element === null || typeof element.getAnimations !== "function") return [];
  return element.getAnimations({ subtree: true }).filter((animation) => {
    if (!onItsWay(animation) || !(animation.effect instanceof KeyframeEffect)) return false;
    return animation.effect.getKeyframes().some((frame) => "height" in frame);
  });
}

/**
 * Tells the user's scrolls from the view's own (ADE motion, "Following the stream"): only the
 * user leaves the live end, by moving up with a wheel, a key, or the scroll bar, by however
 * little; reaching the live end returns to it, whatever moved the view there. It also loads pages
 * near either edge.
 */
function useUserScroll(input: {
  scroller: RefObject<HTMLDivElement | null>;
  /** The position the view last scrolled to itself, whose scroll event is not the user's. */
  selfScrolled: RefObject<number | null>;
  /**
   * The pages' loaders, whether the window ends before the live end, and the room under the rows
   * for the items it dropped there, which the next later page fills.
   */
  loaders: RefObject<{
    onLoadEarlier: () => void;
    onLoadLater: () => void;
    hasLater: boolean;
    room: number;
  }>;
  setFollowing: (following: boolean) => void;
}): void {
  const { scroller, selfScrolled, loaders, setFollowing } = input;
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const input = readerInput(element);
    let previousTop = element.scrollTop;
    // Only the user leaves the live end, by moving up with a wheel, a key, or the scroll bar, by
    // however little. Scrolls the view makes itself, such as following new text or correcting
    // measured heights, never count. The user returns to the live end by reaching it.
    const scrolled = () => {
      const top = element.scrollTop;
      const movedUp = top < previousTop;
      previousTop = top;
      const own = selfScrolled.current !== null && Math.abs(top - selfScrolled.current) < 1;
      selfScrolled.current = null;
      const byUser = !own && input.recent();
      const bottom = fromEnd(element) - loaders.current.room;
      // At the live end the view follows, whatever moved it there.
      if (atLiveEnd(element, loaders.current.hasLater)) setFollowing(true);
      else if (byUser && movedUp) setFollowing(false);
      const ahead = element.clientHeight * PREFETCH_VIEWPORTS;
      if (bottom < ahead) loaders.current.onLoadLater();
      if (element.scrollHeight - element.clientHeight - fromEnd(element) < ahead)
        loaders.current.onLoadEarlier();
    };
    element.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      input.stop();
      element.removeEventListener("scroll", scrolled);
    };
  }, [scroller, selfScrolled, loaders, setFollowing]);
}

/** Moves the view to the list's end, a scroll of the view's own that the user's scroll ignores. */
function toEnd(element: HTMLElement, selfScrolled: RefObject<number | null>): void {
  if (element.scrollTop === 0) return;
  element.scrollTop = 0;
  selfScrolled.current = 0;
}

/**
 * The jump to the conversation's end: it shows the latest window and follows it. It also runs
 * each time `sends` grows, since a message the person sends lands at the end, so the view goes
 * there even when they had scrolled up to read (ADE motion, "Following the stream").
 */
export function useJumpToLatest(
  sends: number,
  showLatest: () => void,
  follow: () => void,
): () => void {
  const jump = () => {
    showLatest();
    follow();
  };
  const jumpToSent = useEffectEvent(jump);
  useEffect(() => {
    if (sends > 0) jumpToSent();
  }, [sends]);
  return jump;
}
