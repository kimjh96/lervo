import type { ConversationItem } from "@lervo/session-host-contract";
import type { Virtualizer } from "@tanstack/react-virtual";
import {
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { KeyScroll } from "./key-scroll";
import { endOf, type ReadersScroll, standsAtEnd } from "./live-end";
import { turnOfKey } from "./turn-of-key";
import { wheelTaker } from "./wheel-taker";

/**
 * Keeps the live end in view: a view that stands there goes to the end of whatever changes its
 * rows, the room the dock covers, or its own height, as when the window is resized. It goes there
 * in the commit or the frame of the change, before that paints. A change that leaves the list as
 * long as it was, such as a reply's new words before they are measured, asks for no scroll; the
 * growth does once it is measured. It goes to the end, not on by as much as the row grew: a scroll
 * rests on whole pixels and a line has a fraction of one, so a reply that grew a line at a time fell
 * behind by each fraction until the view no longer stood at the end (pli_d0c17226).
 *
 * It is judged by where the element stood just before the change, against the list laid out then,
 * read past a place told from before the list last moved the view (`placeOf`), and past what the
 * list's own corrections made of it (`rests`).
 * The page that brings the live end lands below a reader who had come to the end of the pages
 * loaded, and leaves them where they read. A scroll moves the element before its event is heard, so
 * judged by the last event, a reply that grew each frame took every scroll up back to the end.
 *
 * A reader who scrolls up leaves the end with the first pixel, while the scroll runs
 * (`readersScroll`): an arriving row makes the list longer each frame, so one followed for the
 * reach of `END_PX` was taken back to the end each frame before they were out of it. Their scroll
 * also ends the one to the end still under way, which goes on for as long as the end moves. Where
 * the scroll comes to rest within that reach, the view stands at the end again.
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
 * as long as the reply grew (pli_4b6e6082). Neither settles a list that rows still to land would
 * push down (`staysPut`): an end that held still showed the last rows of an opened window far above
 * their place for two frames (pli_3c036421). The rows' landing goes to the end again.
 */
export function useEndInView(input: {
  scroller: RefObject<HTMLDivElement | null>;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  /** What the reader scrolled, apart from what the list wrote. */
  reader: ReadersScroll;
  /** What scroll a key asked for that none has told yet. */
  keyed: KeyScroll;
  /** Whether the window's last row is the conversation's. */
  reachesEnd: boolean;
  /** Whether no row waits to land above the list's first (`usePageLanding`). */
  whole: boolean;
  rows: readonly ConversationItem[];
  endRoom: number;
  /** How far down the whole list lies, which its end goes with (`endRest`). */
  rest: number;
  /** Told each judgment, and whether the reader had scrolled up by it. */
  onAtEnd: (atEnd: boolean, up: boolean) => void;
}): boolean {
  const { scroller, virtualizer, reader, keyed, reachesEnd, whole, rows, endRoom, rest } = input;
  const { onAtEnd } = input;
  const [settled, setSettled] = useState(false);
  const [taker] = useState(wheelTaker);
  const length = virtualizer.getTotalSize() + rest;
  /**
   * The length the last commit gave the list, not one that rows measured since then make. The
   * reader's scroll keeps the end the view had to stand at then (`dueEnd`), which is the farthest its
   * element scrolled at the height the observer last answered. A commit can come between a new
   * height and the observer's word of it, or between a row's growth and the virtualizer's following
   * it, and the end there is one the view has not gone to yet.
   */
  const laidLength = useRef(0);
  const heard = useRef(0);
  const stood = useRef(true);
  const follows = useCallback(
    (element: HTMLElement) => {
      const scrolls = virtualizer.isScrolling || keyed.awaited();
      if (!reader.rests(element) || (scrolls && reader.wentUp(element))) return false;
      reader.standsAt(reader.placeOf(element));
      return true;
    },
    [virtualizer, reader, keyed],
  );
  const goes = useRef(0);
  const goToEnd = useCallback(() => {
    goes.current += 1;
    const go = goes.current;
    // One that a later one replaced has settled nothing, nor has one made before any row.
    const onSettled = () => {
      const element = virtualizer.scrollElement;
      if (go !== goes.current || element === null || virtualizer.options.count === 0) return;
      if (staysPut(virtualizer, element, whole)) setSettled(true);
    };
    virtualizer.scrollToEnd({ onSettled });
  }, [virtualizer, whole]);
  const changed = useEffectEvent(() => {
    const longer = virtualizer.getTotalSize() + rest !== laidLength.current;
    if (!settled || (stood.current && longer)) goToEnd();
  });
  useLayoutEffect(() => {
    if (scroller.current !== null) changed();
  }, [scroller, rows, endRoom, length]);
  useEffect(() => {
    const element = scroller.current;
    if (element === null || !settled) return;
    const judge = () => {
      if (stood.current && reader.wentUp(element)) virtualizer.cancelScroll();
      onAtEnd(reader.rests(element), reader.wentUp(element));
    };
    const scrolled = () => {
      reader.heard(element);
      judge();
    };
    let listens = true;
    const turnOver = () => {
      if (listens) judge();
    };
    const wheeled = (event: WheelEvent) => {
      keyed.wheeled();
      reader.turns(element, event, () => taker.isLists(event, element), turnOver);
      if (stood.current && reader.wentUp(element)) virtualizer.cancelScroll();
    };
    const pressed = (event: KeyboardEvent) => {
      const turn = turnOfKey(event, element);
      if (turn === null) return;
      keyed.asks(element, turn.deltaY);
      reader.turns(element, turn, () => true, turnOver);
      if (stood.current && reader.wentUp(element)) virtualizer.cancelScroll();
    };
    // A block's scroll does not bubble, so it is heard on its way down.
    const blockScrolled = ({ target }: Event) => {
      if (target instanceof Element && target !== element) taker.scrolled(target);
    };
    onAtEnd(reader.rests(element), reader.wentUp(element));
    element.addEventListener("wheel", wheeled, { passive: true });
    // React runs the handlers of what stands in the list at the page's root, after any listener here.
    // Only the window hears a key once they have taken it or left it to the browser.
    window.addEventListener("keydown", pressed);
    element.addEventListener("scroll", scrolled, { passive: true });
    element.addEventListener("scroll", blockScrolled, { capture: true, passive: true });
    return () => {
      listens = false;
      element.removeEventListener("wheel", wheeled);
      window.removeEventListener("keydown", pressed);
      element.removeEventListener("scroll", scrolled);
      element.removeEventListener("scroll", blockScrolled, { capture: true });
    };
  }, [scroller, virtualizer, reader, keyed, taker, onAtEnd, settled]);
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const observer = new ResizeObserver(() => {
      if (reachesEnd && follows(element)) goToEnd();
      heard.current = element.clientHeight;
      reader.laidOut(element, endOf(element));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [scroller, reader, goToEnd, follows, reachesEnd]);
  // Read from the layout each commit made, so the list shows before that commit paints.
  const laid = useEffectEvent((element: HTMLElement) => {
    if (!settled && showsItsEnd(virtualizer, element, whole)) setSettled(true);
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
    const behind = stood.current && !standsAtEnd(reader.placeOf(element), end);
    laidLength.current = length;
    reader.laidOut(element, behind ? Math.min(reader.dueEnd(), end) : end);
    // Rows that grow under a reader who left the end are heard by no scroll.
    if (settled && !stood.current) onAtEnd(reader.rests(element), reader.wentUp(element));
    // A cleanup runs before the next commit's refs and effects, so before anything there scrolls.
    return () => {
      stood.current = reachesEnd && follows(element);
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
  whole: boolean,
): boolean {
  const rows = virtualizer.getVirtualItems();
  const first = rows[0];
  return (
    first !== undefined &&
    (first.index === 0 || first.start <= element.scrollTop) &&
    staysPut(virtualizer, element, whole) &&
    rows.at(-1)?.index === virtualizer.options.count - 1 &&
    rows.every(({ key }) => virtualizer.itemSizeCache.has(key)) &&
    standsAtEnd(element.scrollTop, virtualizer.getTotalSize() - element.clientHeight)
  );
}

/**
 * Whether the rows at the list's end stay where they are as more land above. A list shorter than the
 * view stands at its top, so rows still to land push it down: only one that is `whole` stays.
 */
function staysPut(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  element: HTMLElement,
  whole: boolean,
): boolean {
  const rows = virtualizer.getTotalSize() - virtualizer.options.paddingStart;
  return whole || rows >= element.clientHeight;
}
