import { defaultRangeExtractor, type Range } from "@tanstack/react-virtual";
import { useEffect, useReducer, useRef } from "react";
import { flushSync } from "react-dom";

import { withRowsToMeasure } from "./rows-to-mount";

type Key = string | number | bigint;
type Heights = ReadonlyMap<Key, number>;

/** How many waiting rows are measured in one frame, few enough to leave the frame on time. */
const ROWS_A_FRAME = 4;

/**
 * Measures the rows above the view before the reader comes to them. Measured one by one on the way
 * up, each row shorter than its estimate left a correction that WebKit cannot take while the wheel
 * runs; the virtualizer wrote their sum at the top, and pulled the rows back (pli_68ce27a5).
 *
 * Away from the live end, a page lands with its rows measured already (`landedMeasured`,
 * `usePageLanding`). Those it could not wait for are measured in the frame it lands in, so
 * the reader's place moves once, by the page's true height. They unmount in the same frame, so none
 * paints.
 *
 * At the live end what lands can be a whole window: the one a conversation opens with, or the pages
 * of every agent in a room. Those rows wait, and a few are measured in each frame, the nearest to
 * the view first. Measured in one frame, 600 of them held it for about 0.4 s (pli_e67cf4bc). The
 * rows still waiting as the reader leaves the end keep that pace. A reader who wheels to the top
 * without a pause before they are measured is still pulled back there (conversation-scroll.md).
 *
 * A height holds for what the row showed as it was measured (`shows`), which rows before it can
 * change while it is not mounted: another agent's item that lands between two rows gives the second
 * a speaker line. Such a row is measured again as one never measured is. Trusted, its old height
 * was corrected as the reader came to it: 34 or 50 px on each of 48 rows of a room, and each write
 * dropped the first event of the next flick (pli_b8625522).
 *
 * `shows` counts the view's `width` too, which breaks a row's lines elsewhere. Trusted after a
 * resize, the heights of the old width were corrected as the reader came to them: 2 or 3 moves of
 * 23 to 149 px against the wheel (pli_e2c8fe42). A new width takes every height at once, so those
 * rows wait for their frames also away from the live end.
 *
 * `measured` is told of each row the list measures. `committed` is told of each commit's rows: the
 * heights measured so far once the list has settled at its end, and null before, when only the rows
 * around the view mount; the rows mounted; and the first of them in the flow of the view, since only
 * rows before it are measured aside. A mounted row that the commit changed is measured
 * with it (`measureNow`): the browser tells of a height only before it paints, and by then other
 * agents' items can have unmounted the row, which kept the height it had before the change. What
 * the change brought can also still be opening its space, so once the row unmounts it is measured
 * again as one never measured is.
 */
export function useMeasuredAbove(
  live: boolean,
  width: number,
  count: number,
  keyOf: (index: number) => Key,
  shows: (index: number) => string,
  measureNow: (index: number) => void,
  landedMeasured: (index: number) => boolean,
): {
  rangeExtractor: (range: Range) => number[];
  measured: (index: number) => void;
  committed: (
    heights: Heights | null,
    mounted: readonly { index: number; key: Key }[],
    flowFrom: number,
  ) => void;
} {
  const [, render] = useReducer((renders: number) => renders + 1, 0);
  const known = useRef<Heights | null>(null);
  /** The width at which the rows to measure were last put to wait. */
  const wide = useRef(0);
  /** What each row showed as it was measured, and the mounted rows measured since they mounted. */
  const shown = useRef(new Map<Key, string>());
  const watched = useRef(new Set<Key>());
  /** The mounted rows that a commit changed since they mounted. */
  const changed = useRef(new Set<Key>());
  /** The rows that wait for their frame, and those whose frame has come. */
  const waiting = useRef(new Set<Key>());
  const taken = useRef(new Set<Key>());
  const frame = useRef<number | null>(null);
  /** Whether the height known of a row is that of what it shows now. */
  const holds = (index: number) => {
    const key = keyOf(index);
    if (landedMeasured(index)) return true;
    return known.current?.has(key) === true && shown.current.get(key) === shows(index);
  };
  /** The rows as last committed, which the frame after it takes from. */
  const rows = useRef({ count, keyOf, holds });
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    },
    [],
  );
  const take = () => {
    frame.current = null;
    let room = ROWS_A_FRAME;
    for (let index = rows.current.count - 1; index >= 0 && room > 0; index -= 1) {
      const key = rows.current.keyOf(index);
      if (!waiting.current.delete(key) || rows.current.holds(index)) continue;
      taken.current.add(key);
      room -= 1;
    }
    // Only rows the window has dropped can be left when a frame is not full.
    if (room > 0) waiting.current.clear();
    // Measured and placed in this frame, before it paints.
    flushSync(render);
  };
  return {
    rangeExtractor: (range) => {
      if (known.current === null) return defaultRangeExtractor(range);
      const paced = live || wide.current !== width;
      return withRowsToMeasure(range, (index) => {
        if (holds(index)) return false;
        const key = keyOf(index);
        return taken.current.has(key) || !(paced || waiting.current.has(key));
      });
    },
    measured: (index) => {
      const key = keyOf(index);
      shown.current.set(key, shows(index));
      watched.current.add(key);
      taken.current.delete(key);
    },
    committed: (heights, mounted, flowFrom) => {
      known.current = heights;
      rows.current = { count, keyOf, holds };
      const still = mounted.filter(({ key }) => watched.current.has(key));
      for (const { index, key } of still) {
        const now = shows(index);
        if (shown.current.get(key) === now) continue;
        shown.current.set(key, now);
        changed.current.add(key);
        measureNow(index);
      }
      watched.current = new Set(still.map(({ key }) => key));
      for (const key of changed.current) {
        if (watched.current.has(key)) continue;
        changed.current.delete(key);
        shown.current.delete(key);
      }
      if (heights === null) return;
      if (live || wide.current !== width)
        for (let index = 0; index < flowFrom; index += 1) {
          const key = keyOf(index);
          if (!holds(index) && !taken.current.has(key)) waiting.current.add(key);
        }
      wide.current = width;
      if (waiting.current.size > 0) frame.current ??= requestAnimationFrame(take);
    },
  };
}
