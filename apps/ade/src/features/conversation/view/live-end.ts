import type { Virtualizer } from "@tanstack/react-virtual";

type ScrollWrite = Virtualizer<HTMLDivElement, Element>["options"]["scrollToFn"];

/**
 * How far above its end the view still stands at its end, so a fractional rest at the end keeps
 * following, while a reader who scrolls a few pixels up stops following.
 */
export const END_PX = 4;

/**
 * Whether a view scrolled to `top` stands at a list's `end`, the farthest it scrolls, and follows
 * it. A scroll past the end stands at the end, not above it (pli_a0c2b645).
 */
export function standsAtEnd(top: number, end: number): boolean {
  return top >= end - END_PX;
}

/** The farthest an element scrolls. */
export const endOf = (element: HTMLElement): number => element.scrollHeight - element.clientHeight;

/** Tells a reader's scroll up from a move the list wrote or the browser made. */
export interface ReadersScroll {
  /** The virtualizer's scroll write, whose move is the list's. */
  readonly writes: (write: ScrollWrite) => ScrollWrite;
  /** Notes that the view stands at the end, at `top`. */
  readonly standsAt: (top: number) => void;
  /** Whether the reader has scrolled up since. A list that became shorter took the view up itself. */
  readonly wentUp: (element: HTMLElement) => boolean;
}

/** A scroll rests on whole pixels, so the least a reader scrolls is one. */
const LEAST_SCROLL_PX = 1;

export function readersScroll(): ReadersScroll {
  /** Where the view stands by the list's own writes. */
  let put = 0;
  return {
    writes: (write) => (offset, options, list) => {
      const before = list.scrollElement?.scrollTop ?? 0;
      write(offset, options, list);
      put += (list.scrollElement?.scrollTop ?? 0) - before;
    },
    standsAt: (top) => {
      put = top;
    },
    wentUp: (element) => Math.min(put, endOf(element)) - element.scrollTop >= LEAST_SCROLL_PX,
  };
}
