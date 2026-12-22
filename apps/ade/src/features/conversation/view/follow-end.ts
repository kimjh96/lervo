import { type RefObject, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { followsEnd, type ScrollPlace, standsAtEnd } from "./live-end";

/** Whether the view stands at its end, kept for the renders that read it. */
interface EndWatch {
  atEnd: boolean;
  readonly heard: Set<() => void>;
  readonly subscribe: (changed: () => void) => () => void;
}

/**
 * Whether the view stands at the list's end, and the follow of that end while `follows`, when the
 * window reaches the conversation's live end. The list lays out from its top, so what grows below
 * the reader moves nothing they read; only a view that stood at the end before the list or the view
 * changed size goes to the new end, in the frame that changed it, before it paints (ADE motion,
 * "Following the stream"). Whether it stood there is judged by the end and the scroll as last laid
 * out, not at the last scroll event, and a scroll above the one laid out is the reader's step up,
 * so a reader whose first step up has not yet been heard is not taken back down, however short the
 * step; and whether that end was the live end is judged by the window then laid out, not the
 * one that grew it, so a page that reaches the live end lands below a reader resting at the end of
 * the window before it instead of taking them to its end.
 */
export function useFollowEnd(input: {
  scroller: RefObject<HTMLElement | null>;
  /** The list's content, whose height is the scroll's. */
  content: RefObject<HTMLElement | null>;
  follows: boolean;
  scrollTo: (top: number) => void;
}): boolean {
  const { scroller, content, scrollTo } = input;
  const [watch] = useState(watchEnd);
  // The end and the scroll as last laid out, and whether the window then laid out reached the live
  // end.
  const laid = useRef({ end: 0, top: 0, follows: input.follows });
  const follows = useRef(input.follows);
  useLayoutEffect(() => {
    if (follows.current === input.follows) return;
    follows.current = input.follows;
    // A window that changed without changing the list's height is laid out as it was.
    const element = scroller.current;
    if (element !== null && endOf(element) === laid.current.end)
      laid.current.follows = input.follows;
  });
  useLayoutEffect(() => {
    const element = scroller.current;
    const box = content.current;
    if (element === null || box === null) return;
    const set = (atEnd: boolean) => {
      if (watch.atEnd === atEnd) return;
      watch.atEnd = atEnd;
      for (const changed of watch.heard) changed();
    };
    const read = () => {
      laid.current = { end: endOf(element), top: element.scrollTop, follows: follows.current };
      set(standsAtEnd(element));
    };
    // A scroll event at the scroll last laid out carries no move of the reader's: a change of size
    // it comes after is the observer's to judge, by the place laid out before it.
    const scrolled = () => {
      if (element.scrollTop !== laid.current.top) read();
    };
    const resized = () => {
      const before = laid.current;
      const stood = before.follows && followsEnd(before.end - before.top);
      if (stood && element.scrollTop >= before.top) scrollTo(endOf(element));
      read();
    };
    read();
    element.addEventListener("scroll", scrolled, { passive: true });
    const observer = new ResizeObserver(resized);
    observer.observe(box);
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", scrolled);
      observer.disconnect();
    };
  }, [scroller, content, scrollTo, watch]);
  return useSyncExternalStore(watch.subscribe, () => watch.atEnd);
}

/** A watch that starts at the end, as an empty view stands. */
function watchEnd(): EndWatch {
  const heard = new Set<() => void>();
  return {
    atEnd: true,
    heard,
    subscribe: (changed) => {
      heard.add(changed);
      return () => heard.delete(changed);
    },
  };
}

/** The scroll at which the view shows the end of what it holds. */
function endOf(place: ScrollPlace): number {
  return place.scrollHeight - place.clientHeight;
}
