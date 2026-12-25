import type { Virtualizer } from "@tanstack/react-virtual";

import { afterFrames, FRAMES_TO_ARRIVE, REST_PX } from "./scroll-thread";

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
  /** Notes that a scroll told where the view stands. */
  readonly heard: (element: HTMLElement) => void;
  /**
   * Notes that a wheel turned up. The next place told is the reader's when `scrollsList` says the
   * wheel is the list's, which is asked only while an old place could be told.
   */
  readonly turnedUp: (scrollsList: () => boolean) => void;
  /** Where the view stands, read past a place told from before the list last moved it. */
  readonly placeOf: (element: HTMLElement) => number;
  /** Whether the reader has scrolled up since. A list that became shorter took the view up itself. */
  readonly wentUp: (element: HTMLElement) => boolean;
}

/** A scroll rests on whole pixels, so the least a reader scrolls is one. */
const LEAST_SCROLL_PX = 1;

/**
 * How long a place the list moved the view from can still be told, since the view left it or a
 * scroll last told it: the frames a write takes to arrive, and as many again until the thread's next
 * word. The page reads the old place until that word: four frames in a real window on a busy Mac.
 */
const FRAMES_TOLD = 2 * FRAMES_TO_ARRIVE;

/**
 * After the list moved the view, the thread that scrolls can tell the place from before once more
 * (`scroll-thread.ts`). Taken for the reader's scroll up, it ended the list's own scroll and the
 * following with it: with the wheel at the end and a reply growing, a real window of the app's web
 * view stopped up to 62 px above it (pli_e70f1bdd). So within `FRAMES_TOLD` the view told at a place it
 * was just moved from stands where it was moved to.
 *
 * Place alone cannot tell it from a reader who scrolls up by exactly as much as the list just
 * moved. A wheel that turns the list up does, so it ends the reading past until the list moves the
 * view again. One that a block inside the list takes says nothing of the list (`wheelTaker`).
 * While a row opened, the list left a place each frame, and a slow wheel up met one in 33 of 80
 * runs (pli_841d6118). Without a wheel they leave the end with their next scroll, or once those
 * frames have passed. Any other scroll up is theirs from its first pixel.
 */
export function readersScroll(): ReadersScroll {
  /** Where the view stands by the list's own writes. */
  let put = 0;
  /** Where it stood before, each until no thread can tell it any more. */
  let left: readonly { place: number }[] = [];
  /** Counts the frames in which `place` can be told from now on. */
  const keep = (place: number) => {
    const each = { place };
    left = [...left.filter((other) => other.place !== place), each];
    afterFrames(FRAMES_TOLD, () => {
      left = left.filter((other) => other !== each);
    });
  };
  const puts = (place: number) => {
    if (place === put) return;
    keep(put);
    put = place;
  };
  const leftAt = (told: number) => left.find(({ place }) => Math.abs(told - place) < REST_PX);
  const standing = (element: HTMLElement) => Math.min(put, endOf(element));
  const placeOf = (element: HTMLElement) => {
    const told = element.scrollTop;
    return leftAt(told) === undefined ? told : standing(element);
  };
  return {
    writes: (write) => (offset, options, list) => {
      const element = list.scrollElement;
      // A write from a place told late still moves the view from where it stands.
      const before = element === null ? 0 : placeOf(element);
      // The browser may have taken the view up to the end of a shorter list since the last write.
      const stood = element === null ? 0 : standing(element);
      write(offset, options, list);
      if (element !== null) puts(stood + element.scrollTop - before);
    },
    standsAt: puts,
    heard: (element) => {
      const late = leftAt(element.scrollTop);
      if (late !== undefined) keep(late.place);
    },
    turnedUp: (scrollsList) => {
      if (left.length > 0 && scrollsList()) left = [];
    },
    placeOf,
    wentUp: (element) => standing(element) - placeOf(element) >= LEAST_SCROLL_PX,
  };
}
