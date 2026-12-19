import { distanceFromEnd } from "./live-end";
import { movesWithRow } from "./reading-line";

/**
 * Where the conversation's scroll stands, in whole pixels from its end, against the offset the
 * virtualizer keeps. The part of that offset the scroll cannot stand at is the virtualizer's
 * account; the layout stands at the whole pixel.
 *
 * Each change is written in whole pixels, from where the scroll stands to the nearest whole pixel
 * of the offset asked: WebKit truncates the result of each relative scroll to a whole pixel toward
 * zero, so a change of 0.6 px was lost and one of 1037.8 px moved 1037, and the scroll it reports
 * is a whole pixel too. Rounding each change on its own, from the offset asked last, lost its
 * fraction: a reply below the reader that grew three lines of 36.64 px was written as three changes
 * of 37 px and moved the held row 1.08 px. Carrying the fraction to the next change as well, once
 * the scroll had reported it, counted it twice and moved the held row 1 px at a landing
 * (pli_750bd8c7). Measured from where the scroll stands, the scroll stays within half a pixel of
 * the offset asked. The part it cannot stand at is kept and reported with the scroll: the
 * virtualizer takes the scroll's whole pixel as its offset once the scroll reports at rest, so a
 * fraction kept only by the virtualizer was lost there, and the three lines were written as 37 px
 * each again.
 */
export interface ScrollStand {
  /** Takes a scroll heard at `offset` (the scroller's `scrollTop`) and gives the offset to report. */
  heard(offset: number): number;
  /** Takes the offset the virtualizer asks for and gives the whole-pixel change to write. */
  asked(offset: number): number;
  /**
   * Whether a row's change of size moves the scroll with it (`movesWithRow`), judged where the
   * scroll stands. Judged at the virtualizer's offset, the part it keeps put a reader whose scroll
   * stood at the end room's edge (20 px) 0.234375 px inside the room, and the newest reply grew
   * 36.64 px under them with no write: the row they held moved past their scroll (CI run
   * 50491316740, and a local run of the settled-line scene, pli_750bd8c7).
   */
  movesWith(rowStart: number, endRoom: number): boolean;
}

/** A scroll that stands at the end, with no part kept. */
export function scrollStand(): ScrollStand {
  let stands = 0;
  let part = 0;
  return {
    heard(offset) {
      stands = distanceFromEnd(offset);
      // At the end the scroll stands where the layout does: no part of an offset is left there.
      if (stands === 0) part = 0;
      return stands + part;
    },
    asked(offset) {
      const change = Math.round(offset - stands);
      stands += change;
      part = offset - stands;
      return change;
    },
    movesWith: (rowStart, endRoom) => movesWithRow(rowStart, stands, endRoom),
  };
}
