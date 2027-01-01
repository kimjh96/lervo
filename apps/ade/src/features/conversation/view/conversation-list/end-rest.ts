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

/** How far down the whole list lies, less than a pixel, and where a scroll goes with it. */
export interface EndRest {
  readonly of: (list: LaidList) => number;
  readonly committed: (laid: Laid) => void;
  /** Told the place the list keeps for its view, once a scroll was heard. */
  readonly keeps: (place: number) => void;
  /** The whole pixel a correction to `place` goes to, which the list then lies right for (`of`). */
  readonly pixelFor: (place: number) => number;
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
 * end that moved while they were away. From then on, at the end and away from it, the first row in
 * view keeps the part of a pixel it stands on. What lands or is measured over that row moves it by
 * whole pixels and a part. The browser drops the part of the scroll that follows, so the list takes
 * it, and the scroll goes to the whole pixel that leaves (`pixelFor`): a page that landed about a
 * second after a reader had scrolled up moved the whole text by a pixel (pli_4b5288f7).
 *
 * What opens or grows under that row moves it by whole pixels alone at the end, and not at all away
 * from it. At first the list followed its length all the while at the end: an arriving message
 * changed the length's part in each frame of its opening, so every row in view stood on another part
 * of a pixel in each (pli_3e678b88).
 *
 * A list shorter than its `view` stands at the view's top and scrolls nowhere, so it lies where it
 * starts: moved by its end, its first row went up and down as the last one grew (pli_6511df09).
 */
export function endRest(): EndRest {
  let laid: Laid = { length: 0, rest: 0, first: undefined, atEnd: false };
  /** How long the list was as its reader last stood at the live end. */
  let ended = 0;
  /**
   * The place the list keeps for its view, and the whole pixel the view stands at. The virtualizer
   * keeps a place it wrote as it asked for it, part and all, and the next correction counts on from it.
   * `rest` is how far down the list lies for that pixel, which the commit after the last write lays.
   */
  let view = { kept: 0, stands: 0, rest: 0 };
  return {
    of: ({ length, view: height, live, rows }) => {
      if (length <= height) return 0;
      if (live && !laid.atEnd && length !== ended) return toNextPixel(length);
      const first = rows.find(({ key }) => key === laid.first?.key);
      if (first !== undefined && laid.first !== undefined)
        return toNextPixel(first.start - laid.first.start - laid.rest);
      return live && laid.atEnd ? toNextPixel(length) : laid.rest;
    },
    committed: (now) => {
      laid = now;
      view = { ...view, rest: now.rest };
      if (now.atEnd) ended = now.length;
    },
    keeps: (place) => {
      if (place !== view.kept) view = { kept: place, stands: Math.round(place), rest: laid.rest };
    },
    pixelFor: (place) => {
      const went = place - view.kept - view.rest;
      const rest = toNextPixel(went);
      view = { kept: place, stands: Math.round(view.stands + went + rest), rest };
      return view.stands;
    },
  };
}
