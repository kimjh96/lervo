/** Half of the smallest part of a pixel the browser lays out in, so a sum's own error adds none. */
const SUM_ERROR_PX = 1 / 128;

/** Where a row of the list starts, by the key that stays its own. */
interface RowStart {
  readonly key: string | number | bigint;
  readonly start: number;
}

/** What a list's place on whole pixels is read from. */
interface LaidList {
  /** How long the list is, and how high the view that shows it. */
  readonly length: number;
  readonly view: number;
  /** Whether the reader stands at the live end. */
  readonly live: boolean;
  /** The rows mounted now. */
  readonly rows: readonly RowStart[];
}

/** What a commit laid: how long the list, how far down, and the row it showed first. */
interface Laid {
  readonly length: number;
  readonly rest: number;
  readonly first: RowStart | undefined;
  /** Whether it showed the list's rows at the live end. */
  readonly atEnd: boolean;
}

/** How far down the whole list lies, less than a pixel. */
interface EndRest {
  readonly of: (list: LaidList) => number;
  readonly committed: (laid: Laid) => void;
}

/** What `length` lacks to the next whole pixel. */
const toNextPixel = (length: number) => Math.max(0, Math.ceil(length - SUM_ERROR_PX) - length);

/**
 * How far down the list lies so that what the reader sees stands still. A scroll rests on whole
 * pixels, and a row can be parts of one tall: as the rows above a conversation just opened landed,
 * each changed the part the list's length ended on, so the newest message went up or down by it
 * beside the status line, which holds still (pli_a8ec26c3).
 *
 * A conversation shows with its end on a whole pixel, and so does one whose reader comes back to an
 * end that moved while they were away. From then on the first row in view keeps the part of a pixel it stands on. What lands
 * over that row is made up for, and what opens or grows under it moves it by whole pixels alone. At
 * first the list followed its length all the while: an arriving message changed the length's part in
 * each frame of its opening, so every row in view stood on another part of a pixel in each
 * (pli_3e678b88).
 *
 * Away from the end it stays as it was: a reader there keeps the row they read, whatever grows under
 * it. A list shorter than its `view` stands at the view's top and scrolls nowhere, so it lies where
 * it starts: moved by its end, its first row went up and down as the last one grew (pli_6511df09).
 */
export function endRest(): EndRest {
  let laid: Laid = { length: 0, rest: 0, first: undefined, atEnd: false };
  /** How long the list was as its reader last stood at the live end. */
  let ended = 0;
  return {
    of: ({ length, view, live, rows }) => {
      if (length <= view) return 0;
      if (!live || (!laid.atEnd && length === ended)) return laid.rest;
      const first = laid.atEnd ? rows.find(({ key }) => key === laid.first?.key) : undefined;
      if (first === undefined || laid.first === undefined) return toNextPixel(length);
      return toNextPixel(first.start - laid.first.start - laid.rest);
    },
    committed: (now) => {
      laid = now;
      if (now.atEnd) ended = now.length;
    },
  };
}
