import type { ConversationItem } from "@lervo/session-host-contract";
import { onItsWay } from "@lervo/ui";
import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import {
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { keptScroll } from "./kept-scroll";
import { estimatedRowHeight } from "./row-estimate";
import { exactRowHeight } from "./row-height";

/** The key of the conversation's first row. */
const FIRST_ROW = "first-row";
/**
 * How many viewports from either edge the next page loads. A page that loaded only at the very
 * top landed while the wheel pressed against the top, and the view jumped as it took its place
 * (2026-11-28); loading ahead lets each page land out of sight.
 */
const PREFETCH_VIEWPORTS = 1.5;
/** The most frames a list stays hidden while its measured height settles. */
const PLACE_FRAMES = 12;
/** How close to its end the virtualizer keeps the end in place, its own default. */
const END_THRESHOLD_PX = 1;
/** How close to the bottom counts as the live end, so a bounce at the bottom stays there. */
const LIVE_END_PX = 4;
/** How long after a wheel, key, or drag a scroll counts as the user's. */
const USER_SCROLL_MS = 300;
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/**
 * The conversation's virtualized list, following its live end (ADE motion, "Following the
 * stream"): only items near the viewport mount, and their heights are measured once per item. The
 * newest text stays in view until the user scrolls up, by however little; the item the user reads
 * stays in place when items are added or dropped above it; and pages load near either edge. The
 * list is `placed` once its measured height settles at the end, so its first layout never shows.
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
  /** How far the rows stand below the list's top, which keeps the conversation's end on a pixel. */
  fraction: number;
  follow: () => void;
} {
  const { scroller } = input;
  const { holding, settled, opened, judge } = useToggledLines(input.toggles, input.opens, scroller);
  const [kept] = useState(keptScroll);
  // The interface does not use the React Compiler, so the virtualizer's unmemoizable functions
  // need no compiler support.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: input.items.length,
    getScrollElement: () => scroller.current,
    observeElementOffset: kept.observeElementOffset,
    scrollToFn: kept.scrollToFn,
    estimateSize: (index) => estimatedRowHeight(input.items[index]),
    // The conversation's first item keeps one key, so the session's copy of the first message
    // replaces the stand-in of work just sent in place instead of mounting its row again.
    getItemKey: (index) =>
      index === 0 && !input.hasEarlier ? FIRST_ROW : (input.items[index]?.itemId ?? index),
    overscan: 8,
    // Each row keeps its exact height; the virtualizer's own measure rounds it.
    measureElement: exactRowHeight,
    // A conversation grows at its end and loads earlier pages at its start, so the virtualizer
    // keeps the item the reader is on in place whenever items are added or dropped around it, in
    // the same step that tracks its own scroll offset. The view's own correction of an earlier
    // page, run after the virtualizer's, moved the view against it (2026-11-28).
    anchorTo: "end",
    // At the end, the virtualizer also keeps the end in place as any row's height changes. A line
    // the user opens or closes stays under the pointer instead, so the end is not kept until the
    // view judges where that line left it. Kept, a line opened at the end slid up as its space
    // opened (2026-12-07).
    scrollEndThreshold: holding ? Number.NEGATIVE_INFINITY : END_THRESHOLD_PX,
  });
  /** The position the view last scrolled to itself, whose scroll event is not the user's. */
  const selfScrolled = useRef<number | null>(null);
  const loaders = useRef(input);
  loaders.current = input;
  const [following, setFollowing] = useState(true);
  /** Whether the list is placed yet, which the effect that follows the end reads as it runs. */
  const placedNow = useRef<"now" | "arrive" | null>(null);
  const live = following && !input.hasLater;
  const last = input.items.at(-1);
  const lastLength = last !== undefined && "text" in last ? last.text.length : 0;
  const totalSize = virtualizer.getTotalSize();
  // The browser rounds the scroll height to a whole pixel, so a list and dock whose heights add up
  // to a fraction leave the conversation's end that fraction off the working line's room (19.52
  // and 19.88 px for a room of 20, pli_ddb19275). The fraction goes above the first row instead.
  // It moves every row, which at the live end stays out of sight because the view keeps the end;
  // a reader holding a place keeps the fraction they had, or each row measured above them moved
  // the rows they read by up to a pixel (pli_8ba71878).
  const [fraction, setFraction] = useState(0);
  const endFraction =
    Math.ceil(totalSize + input.dockHeight - 0.001) - totalSize - input.dockHeight;
  if (live && endFraction !== fraction) setFraction(endFraction);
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
      if (
        live &&
        opened &&
        element.scrollHeight - element.scrollTop - element.clientHeight > LIVE_END_PX
      )
        setFollowing(false);
      return;
    }
    if (!live) return;
    element.scrollTop = element.scrollHeight;
    selfScrolled.current = element.scrollTop;
    // Until the list is placed, the virtualizer reads the end now rather than from the next
    // frame's scroll event, so the end's rows mount and are measured before the first paint.
    if (placedNow.current === null) element.dispatchEvent(new Event("scroll"));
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
  placedNow.current = placed;

  useUserScroll({ scroller, selfScrolled, loaders, setFollowing });

  return { virtualizer, live, placed, fraction, follow: () => setFollowing(true) };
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
    if (!input.live) return;
    element.scrollTop = element.scrollHeight;
    selfScrolledRef.current = element.scrollTop;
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
  useLayoutEffect(() => {
    if (toggles === 0) return;
    let current = true;
    const settle = () => {
      if (current) setSettled(toggles);
    };
    const spaces = movingSpaces(scroller.current);
    let frame = 0;
    if (spaces.length > 0)
      void Promise.all(spaces.map((space) => space.finished.catch(() => undefined))).then(settle);
    else frame = requestAnimationFrame(() => (frame = requestAnimationFrame(settle)));
    return () => {
      current = false;
      cancelAnimationFrame(frame);
    };
  }, [toggles, scroller]);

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
 * little; reaching the bottom returns to it, whatever moved the view there. It also loads pages
 * near either edge.
 */
function useUserScroll(input: {
  scroller: RefObject<HTMLDivElement | null>;
  /** The position the view last scrolled to itself, whose scroll event is not the user's. */
  selfScrolled: RefObject<number | null>;
  loaders: RefObject<{ onLoadEarlier: () => void; onLoadLater: () => void }>;
  setFollowing: (following: boolean) => void;
}): void {
  const { scroller, selfScrolled, loaders, setFollowing } = input;
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    let dragging = false;
    let userAt = Number.NEGATIVE_INFINITY;
    let previousTop = element.scrollTop;
    // Only the user leaves the live end, by moving up with a wheel, a key, or the scroll bar, by
    // however little. Scrolls the view makes itself, such as following new text or correcting
    // measured heights, never count. The user returns to the live end by reaching the bottom.
    const user = () => (userAt = performance.now());
    const key = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key)) user();
    };
    const press = () => {
      dragging = true;
      user();
    };
    const release = () => (dragging = false);
    const scrolled = () => {
      const top = element.scrollTop;
      const movedUp = top < previousTop;
      previousTop = top;
      const own = selfScrolled.current !== null && Math.abs(top - selfScrolled.current) < 1;
      selfScrolled.current = null;
      const byUser = !own && (dragging || performance.now() - userAt < USER_SCROLL_MS);
      const bottom = element.scrollHeight - top - element.clientHeight;
      // At the bottom the view is at the live end, whatever moved it there.
      if (bottom <= LIVE_END_PX) setFollowing(true);
      else if (byUser && movedUp) setFollowing(false);
      const ahead = element.clientHeight * PREFETCH_VIEWPORTS;
      if (bottom < ahead) loaders.current.onLoadLater();
      if (top < ahead) loaders.current.onLoadEarlier();
    };
    element.addEventListener("scroll", scrolled, { passive: true });
    element.addEventListener("wheel", user, { passive: true });
    element.addEventListener("keydown", key);
    element.addEventListener("pointerdown", press);
    globalThis.addEventListener("pointerup", release);
    return () => {
      element.removeEventListener("scroll", scrolled);
      element.removeEventListener("wheel", user);
      element.removeEventListener("keydown", key);
      element.removeEventListener("pointerdown", press);
      globalThis.removeEventListener("pointerup", release);
    };
  }, [scroller, selfScrolled, loaders, setFollowing]);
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
