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
   * scroll stands once the virtualizer's `offset` is written: the whole pixel `asked` would write
   * it to, or where it stands while the virtualizer keeps no offset yet. Judged at the
   * virtualizer's offset itself, the part it keeps put a reader whose scroll stood at the end
   * room's edge (20 px) 0.234375 px inside the room, and the newest reply grew 36.64 px under them
   * with no write: the row they held moved past their scroll (CI run
   * 50491316740, and a local run of the settled-line scene, pli_750bd8c7). Judged where the scroll
   * last stood, a landing's rows measured after the virtualizer had moved its offset 7200 px to
   * keep the reader's row and before it wrote that move were judged at the old scroll, past the
   * view; two of them grew 119 px each with no write and the reader's row moved 237.6 px (the rest
   * scene, CI and local, pli_750bd8c7). The scroll is read where it stands now (`scrollTop`), not
   * where it was last heard: a reader's step reaches the scroll before its event reaches the list,
   * and a reply that arrived in that step was judged 60 px short of the reader, inside the end
   * room, while the reader stood past it; the reply grew 14 px with no write and moved the row
   * they held (earlier pages scene near the end, local, pli_750bd8c7).
   */
  movesWith(rowStart: number, offset: number | null, endRoom: number, scrollTop: number): boolean;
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
    movesWith: (rowStart, offset, endRoom, scrollTop) =>
      movesWithRow(
        rowStart,
        distanceFromEnd(scrollTop) + (offset === null ? 0 : Math.round(offset - stands)),
        endRoom,
      ),
  };
}
