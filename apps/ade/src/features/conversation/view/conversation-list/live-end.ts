import type { Virtualizer } from "@tanstack/react-virtual";

import { leftPlaces } from "./left-places";
import { afterFrames, FRAMES_TOLD } from "./scroll-thread";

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
   * Whether the view rests at the end it had to stand at. The list's own corrections neither take it
   * off that end nor bring a reader who stood above it there.
   */
  readonly rests: (element: HTMLElement) => boolean;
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
 * Only a place the view stood at can be told. Under a reader above the end the list also kept the
 * places it would have stood at had they not scrolled up. As eight rows above grew by 34 px each,
 * the view of one 160 px above the end came to such a place, was read as standing at the end, and
 * was thrown down to it (pli_d6b91da0). Nor is a place from before kept once the reader has scrolled
 * up: a correction can bring them just there (pli_fa8e56d3).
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
 * Nor does a correction bring a reader to the end. As another agent's first message named the
 * speakers of the rows above, four rows grew by 34 px each, and the list took the view down by as
 * much before it was laid out that much longer. The browser stopped the fourth at the old end. A
 * reader 10 to 60 px above the end was counted as standing there and thrown down to the new one
 * (pli_d6b91da0). Rows that grow by themselves make the element longer at once, before any commit: a
 * correction then goes past the end last laid out with nothing cut off, and the reader was thrown
 * down all the same. So they stand above the end until the list writes again, which it does once it is laid
 * out longer, or until the frames its layout can take have passed.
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
  /** Where it stood before. */
  const left = leftPlaces();
  /**
   * Where the view stood when a place was last told or written, the list's end then, whether the
   * reader had scrolled up to there, and whether they stood away from the end, by that or by rows
   * that grew under them.
   */
  let known = { place: 0, end: 0, up: false, away: false };
  /** The end the view last had to stand at. */
  let due = 0;
  /** The place at the end due where a correction left a reader who stood above the end. */
  let met: { place: number } | null = null;
  const puts = (place: number) => {
    if (place === put) return;
    left.keep(put);
    put = place;
  };
  const hasMet = (element: HTMLElement) => met?.place === element.scrollTop;
  const standing = (element: HTMLElement) =>
    hasMet(element) ? put : Math.min(put, endOf(element));
  /** The place told, read past one from before the list last moved the view. */
  const arrivedAt = (element: HTMLElement) => {
    const told = element.scrollTop;
    const goesDown = down !== null && !known.up;
    const stands = left.at(told) !== undefined || (goesDown && told < standing(element));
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
  /** The end the view has to stand at to rest there. */
  const dueIn = (element: HTMLElement) => Math.min(due, endOf(element));
  const rests = (element: HTMLElement) => {
    const kept = placeOf(element) + (wentUp(element) ? 0 : raised);
    return !hasMet(element) && standsAtEnd(kept, dueIn(element));
  };
  /** Notes a correction that left a reader above the end at `place`, which is at the end due. */
  const meets = (place: number) => {
    const each = { place };
    met = each;
    afterFrames(FRAMES_TOLD, () => {
      if (met === each) met = null;
    });
  };
  /** Takes the place told for where the reader is. */
  const takes = (element: HTMLElement) => {
    knows(element);
    if (wentUp(element)) raised = 0;
    if (!showsUp(element)) return;
    turned = false;
    left.forget();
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
      // A write from a place told late still moves the view from where it stands.
      const before = element === null ? 0 : placeOf(element);
      // The browser may have taken the view up to the end of a shorter list since the last write.
      const stood = element === null ? 0 : standing(element);
      // Any place but the one the list keeps is one it was asked to go to.
      const corrects = element !== null && offset === list.scrollOffset;
      const raises = corrects && !wentUp(element);
      const isAbove = corrects && !rests(element);
      write(offset, options, list);
      if (element === null) return;
      met = null;
      if (isAbove && standsAtEnd(element.scrollTop, dueIn(element))) meets(element.scrollTop);
      const moved = element.scrollTop - before;
      raised = raises ? Math.max(0, raised - moved) : 0;
      // Under a reader last known to be up the view never stood at `put`, so no thread can tell it.
      if (known.up && stood - before >= LEAST_SCROLL_PX) put = stood + moved;
      else puts(stood + moved);
      knows(element);
      if (!known.up) due = Math.min(due, known.end);
    },
    standsAt: (top) => {
      turned = false;
      puts(top);
    },
    heard: (element) => {
      const late = left.at(element.scrollTop);
      if (late !== undefined) left.keep(late);
      takes(element);
    },
    turns: (element, { deltaX, deltaY }, scrollsList, onOver) => {
      if (deltaY > 0) {
        if (turned && scrollsList()) turned = false;
        turnsDown(element, onOver);
      }
      if (deltaY >= 0) return;
      down = null;
      if (element.scrollTop <= 0 || (left.isEmpty() && wentUp(element))) return;
      if (!scrollsList()) return;
      left.forget();
      turned = -deltaY > Math.abs(deltaX);
    },
    placeOf,
    rests,
    wentUp,
    laidOut: (element, end) => {
      // No scroll or write tells that the browser held the view at a shorter list's end.
      if (!wentUp(element)) puts(standing(element));
      due = end;
      if (isCutOff(element)) afterFrames(1, () => knows(element));
    },
    dueEnd: () => due,
  };
}
