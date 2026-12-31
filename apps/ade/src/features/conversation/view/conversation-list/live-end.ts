import type { Virtualizer } from "@tanstack/react-virtual";

import { afterFrames, FRAMES_TOLD, REST_PX } from "./scroll-thread";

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
   * Notes a wheel, or a key that scrolls. The reader goes up with one that turns up, and back down
   * with one that turns down, when `scrollsList` says it is the list's. That is asked only of one
   * that tells what the place does not. A place above told after a turn down says nothing until
   * `onOver` is called, and no scroll need come by then: whoever judges by the place does so again.
   */
  readonly turns: (
    element: HTMLElement,
    turn: Pick<WheelEvent, "deltaX" | "deltaY">,
    scrollsList: () => boolean,
    onOver: () => void,
  ) => void;
  /**
   * Where the view stands, read past a place told from before the list last moved it, and past the
   * end of a list that became shorter than where a reader stood.
   */
  readonly placeOf: (element: HTMLElement) => number;
  /**
   * Where the view would stand had the list's own corrections not taken it up, which is what tells
   * whether it left the end. It is `placeOf` once the reader has scrolled up.
   */
  readonly placeKept: (element: HTMLElement) => number;
  /** Whether the reader has scrolled up since. A list that became shorter took the view up itself. */
  readonly wentUp: (element: HTMLElement) => boolean;
  /** Notes that the list was laid out, and the `end` its view had to stand at then. */
  readonly laidOut: (element: HTMLElement, end: number) => void;
  /**
   * The end the view last had to stand at: the one last laid out, or a nearer one the list has
   * written a view at its end to since.
   */
  readonly dueEnd: () => number;
}

/** A scroll rests on whole pixels, so the least a reader scrolls is one. */
const LEAST_SCROLL_PX = 1;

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
 * runs (pli_841d6118).
 *
 * That wheel is also the reader's scroll up by itself, until a scroll shows it. The browser drops a
 * wheel that meets a write in the same frame, and a full window that takes a row each frame writes
 * in every one: 30 wheels of 3 px moved the view by none, so a reader who scrolled slowly was held
 * at the end (pli_65fad472). Once the following ends, no write meets the next wheel. Where the list
 * did not grow meanwhile, the view still stands at the end and follows again. A wheel that goes more
 * sideways than up may belong to code it reached the edge of, so only a scroll shows that one.
 * A wheel back down takes back one that no scroll has shown. Kept past it, the reader's return to
 * the end still read as a scroll up, and the next row left them behind.
 *
 * A key that scrolls the list says the same (`turnOfKey`). The browser moves the view by it over
 * several frames, and each write of the list ends that: Page Up at the end of a list that took an
 * item every 110 ms moved the view by none on a busy Mac (pli_e3331271).
 *
 * A reader who has scrolled up stands at none of the places the list kept for its end, so none is
 * kept for them. Rows that named their speakers corrected the scroll by four times 34 px, and a
 * reader 34, 102, or 136 px above the end came to stand just where the list would have had them
 * before. Read as told late, that place took them to the end each time (pli_fa8e56d3).
 *
 * Nor does a correction take such a reader to the end. It comes before the element is as long as the
 * rows it is for, so the browser cuts it off at the end from before: four times 34 px put a reader
 * who stood 34 px up there, and the next commit took them on to the new end (pli_fa8e56d3). Until
 * the list writes their place in the longer element, or a frame passes, they stand as far above
 * that end as they did.
 *
 * Without either they leave the end with their next scroll, or once those frames have passed. Any
 * other scroll up is theirs from its first pixel.
 *
 * But no one goes up by turning down. As a wheel turned down anew at the end, the installed app's
 * page read a place 7 px, and once 49 px, above it for one frame, and "Jump to latest" came and went
 * (pli_97a43161). So for `FRAMES_TOLD` after a wheel or a key that turns down, a reader who had not
 * scrolled up stands where the list put them, whatever place above that is told. One who still
 * stands above once those frames are over, as by the scroll bar, went up.
 *
 * The list also takes the view off the end itself. As rows above are measured, it corrects the
 * scroll by what each became, and the browser cuts off the part of a correction that goes past the
 * end, so the ones that go up are left over. A full window of tool lines that arrived 20 ms apart
 * stood 7 px above its end that way and stopped following with nobody scrolling (pli_65fad472). So
 * what corrections took the view up is kept, until the reader scrolls up or the list goes to a
 * place it was asked for.
 *
 * A list that becomes shorter takes a reader up to its new end too, and there the place alone says
 * they stand at the end. A long window lets go of its oldest rows once its reader is back at the
 * live end, but the virtualizer holds that back while the wheel runs. A reader who had wheeled up
 * again by then stood past the new end for as long as it took the list to write their place, was
 * counted as standing there, and was thrown down to it: 4,800 px (pli_a8d06c73). So until a scroll
 * or a write tells their place in the shorter list, they stand as far above its end as they last
 * stood above the longer one's. That holds only for a reader who had scrolled up or stood away from
 * the end: what corrections took the view up is no reader's distance, and read as one it ended the
 * following with nobody scrolling.
 *
 * The same holds for one who stands just where the shorter list ends. A row grew under a reader who
 * had left the end, and they wheeled down to where the end had been. The list then took back the
 * 164 px it had held for a row above, in a commit before its write of their place, and that place
 * was the new end. They were counted as standing there and lost those 164 px (pli_f2b3c616). No
 * scroll tells of a reader the browser does not move, so a frame with no word of them ends this.
 *
 * A list can become shorter and longer again before the following is judged. The view then stands
 * at the shorter list's end, where the list or the browser took it, so that is the end it is judged
 * against and the place it stood at. Judged against the longer list from before, it read as above
 * its end, or as scrolled up, with nobody scrolling (pli_dc29302e).
 */
export function readersScroll(): ReadersScroll {
  /** Where the view stands by the list's own writes. */
  let put = 0;
  /** How far the list's corrections have the view above where it stood. */
  let raised = 0;
  /** Whether a wheel turned the list up that no scroll has shown yet. */
  let turned = false;
  /** What last turned down, for as long as a place told can be from its scroll. */
  let down: object | null = null;
  /** Where it stood before, each until no thread can tell it any more. */
  let left: readonly { place: number }[] = [];
  /**
   * Where the view stood when a place was last told or written, the list's end then, whether the
   * reader had scrolled up to there, and whether they stood away from the end, by that or by rows
   * that grew under them.
   */
  let known = { place: 0, end: 0, up: false, away: false };
  /**
   * The place at the element's end that the list's correction took a reader who had scrolled up to,
   * and the place they are read at meanwhile: as far above it as they were.
   */
  let held: { readonly told: number; readonly place: number } | null = null;
  /** The end the view last had to stand at. */
  let due = 0;
  /** Counts the frames in which `place` can be told from now on. */
  const keep = (place: number) => {
    const each = { place };
    left = [...left.filter((other) => other.place !== place), each];
    afterFrames(FRAMES_TOLD, () => {
      left = left.filter((other) => other !== each);
    });
  };
  const puts = (place: number, stoodThere = true) => {
    if (place === put) return;
    if (stoodThere) keep(put);
    put = place;
  };
  const leftAt = (told: number) => left.find(({ place }) => Math.abs(told - place) < REST_PX);
  const standing = (element: HTMLElement) => Math.min(put, endOf(element));
  /** The place told, read past one from before the list last moved the view. */
  const arrivedAt = (element: HTMLElement) => {
    const told = element.scrollTop;
    if (told === held?.told) return held.place;
    const goesDown = down !== null && !known.up;
    const stands = leftAt(told) !== undefined || (goesDown && told < standing(element));
    return stands ? standing(element) : told;
  };
  const liesUp = (element: HTMLElement, place: number) =>
    standing(element) - place >= LEAST_SCROLL_PX;
  const knows = (element: HTMLElement) => {
    const place = arrivedAt(element);
    const end = endOf(element);
    const up = turned || liesUp(element, place);
    known = { place, end, up, away: up || !standsAtEnd(place + raised, Math.min(due, end)) };
  };
  /** Whether the list became shorter than a reader away from its end stood, with no word of them since. */
  const isCutOff = (element: HTMLElement) => {
    const end = endOf(element);
    const reached = known.end > end && standsAtEnd(known.place, end);
    return known.away && reached && element.scrollTop >= Math.min(known.place, end);
  };
  const placeOf = (element: HTMLElement) => {
    return isCutOff(element) ? endOf(element) - (known.end - known.place) : arrivedAt(element);
  };
  const showsUp = (element: HTMLElement) => liesUp(element, placeOf(element));
  const wentUp = (element: HTMLElement) => turned || showsUp(element);
  /** Takes the place told for where the reader is. */
  const takes = (element: HTMLElement) => {
    knows(element);
    if (wentUp(element)) raised = 0;
    if (!showsUp(element)) return;
    turned = false;
    left = [];
  };
  const turnsDown = (element: HTMLElement, onOver: () => void) => {
    // A scroll up before it may not have been heard yet.
    knows(element);
    const each = {};
    down = each;
    afterFrames(FRAMES_TOLD, () => {
      if (down !== each) return;
      down = null;
      takes(element);
      onOver();
    });
  };
  return {
    writes: (write) => (offset, options, list) => {
      const element = list.scrollElement;
      if (element === null) return write(offset, options, list);
      const above = known.up && showsUp(element);
      // Any place but the one the list keeps is one it was asked to go to.
      const keeps = offset === list.scrollOffset;
      const corrects = keeps && !wentUp(element);
      held = null;
      // A write from a place told late still moves the view from where it stands.
      const before = placeOf(element);
      // The browser may have taken the view up to the end of a shorter list since the last write.
      const stood = above ? put : standing(element);
      write(offset, options, list);
      const told = element.scrollTop;
      const moved = told - before;
      raised = corrects ? Math.max(0, raised - moved) : 0;
      puts(stood + moved, !above);
      if (keeps && above && standsAtEnd(told, endOf(element))) {
        const distance = stood - before;
        put = told + distance;
        held = { told, place: told - distance };
      }
      knows(element);
      if (!known.up) due = Math.min(due, known.end);
    },
    standsAt: (top) => {
      held = null;
      turned = false;
      puts(top);
    },
    heard: (element) => {
      const late = leftAt(element.scrollTop);
      if (late !== undefined) keep(late.place);
      takes(element);
    },
    turns: (element, { deltaX, deltaY }, scrollsList, onOver) => {
      if (deltaY > 0) {
        if (turned && scrollsList()) turned = false;
        turnsDown(element, onOver);
      }
      if (deltaY >= 0) return;
      down = null;
      if (element.scrollTop <= 0 || (left.length === 0 && wentUp(element))) return;
      if (!scrollsList()) return;
      left = [];
      turned = -deltaY > Math.abs(deltaX);
    },
    placeOf,
    placeKept: (element) => placeOf(element) + (wentUp(element) ? 0 : raised),
    wentUp,
    laidOut: (element, end) => {
      // No scroll or write tells that the browser held the view at a shorter list's end.
      if (!wentUp(element)) puts(standing(element));
      due = end;
      const holds = held;
      if (holds === null && !isCutOff(element)) return;
      afterFrames(1, () => {
        if (held === holds) held = null;
        knows(element);
      });
    },
    dueEnd: () => due,
  };
}
