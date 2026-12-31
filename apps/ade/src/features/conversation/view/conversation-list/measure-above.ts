import { defaultRangeExtractor, type Range } from "@tanstack/react-virtual";
import { useEffect, useReducer, useRef } from "react";
import { flushSync } from "react-dom";

import { changedOverWords } from "./row-marks";
import { ROWS_A_FRAME, withRowsToMeasure } from "./rows-to-mount";

type Key = string | number | bigint;
type Heights = ReadonlyMap<Key, number>;

/**
 * Measures the rows above the view before the reader comes to them. Measured one by one on the way
 * up, each row shorter than its estimate left a correction that WebKit cannot take while the wheel
 * runs; the virtualizer wrote their sum at the top, and pulled the rows back (pli_68ce27a5).
 *
 * Rows that come before the list's first land with their heights measured already
 * (`landed`, `usePageLanding`), so the reader's place moves once, by their true height. Such a height
 * stops holding as any other does.
 *
 * What lands between the list's rows is measured here: the pages of other agents in a room. At the
 * live end those rows wait, and a few are measured in each frame, the nearest to the view first.
 * Measured in one frame, 600 of them held it for about 0.4 s (pli_e67cf4bc). The rows still waiting
 * as the reader leaves the end keep that pace.
 *
 * A height holds for what the row showed as it was measured (`shows`), which rows before it can
 * change while it is not mounted: another agent's item that lands between two rows gives the second
 * a speaker line. Trusted, its old height was corrected as the reader came to it: 34 or 50 px on
 * each of 48 rows of a room, and each write dropped the first event of the next flick
 * (pli_b8625522). `shows` counts the view's width too, which breaks a row's lines elsewhere:
 * trusted after a resize, the old heights made 2 or 3 moves of 23 to 149 px against the wheel
 * (pli_e2c8fe42).
 *
 * A row whose height no longer holds is measured again, and waits for its frame wherever the reader
 * is: a new width takes every height at once, and 383 rows were measured in the frame a reader then
 * jumped down past them.
 *
 * No row is taken while a key scrolls the list (`keyScrolls`), since the write that corrects the
 * place for its height would end that scroll. A wheel's goes on, so the rows need not wait for it.
 *
 * `measured` is told of each row the list measures, and whether the row's space still moves, as one
 * that arrives opens it: a height on the way is not the row's, so a row that unmounts then is measured
 * again. `committed` is told of each commit's rows: the
 * heights measured so far once the list has settled at its end, and null before, when only the rows
 * around the view mount; the rows mounted; and the first of them in the flow of the view, since only
 * rows before it are measured aside. A mounted row that the commit changed is measured
 * with it (`measureNow`): the browser tells of a height only before it paints, and by then other
 * agents' items can have unmounted the row, which kept the height it had before the change. What
 * the change brought can also still be opening its space, so once the row unmounts it is measured
 * again.
 */
export function useMeasuredAbove(
  live: boolean,
  count: number,
  keyOf: (index: number) => Key,
  shows: (index: number) => number,
  measureNow: (index: number, overWords: boolean) => void,
  landed: (index: number) => "holds" | "stale" | null,
  keyScrolls: () => boolean,
): {
  rangeExtractor: (range: Range) => number[];
  measured: (index: number, moving: boolean) => void;
  committed: (
    heights: Heights | null,
    mounted: readonly { index: number; key: Key }[],
    flowFrom: number,
  ) => void;
} {
  const [, render] = useReducer((renders: number) => renders + 1, 0);
  const known = useRef<Heights | null>(null);
  /** What each row showed as it was measured, and the mounted rows measured since they mounted. */
  const shown = useRef(new Map<Key, number>());
  const watched = useRef(new Set<Key>());
  /** The mounted rows that a commit changed since they mounted. */
  const changed = useRef(new Set<Key>());
  /** The mounted rows whose last height was one on the way to theirs. */
  const opening = useRef(new Set<Key>());
  /** The rows that wait for their frame, and those whose frame has come. */
  const waiting = useRef(new Set<Key>());
  const taken = useRef(new Set<Key>());
  const frame = useRef<number | null>(null);
  /** Whether the height known of a row is that of what it shows now. */
  const holds = (index: number) => {
    const key = keyOf(index);
    if (landed(index) === "holds") return true;
    return known.current?.has(key) === true && shown.current.get(key) === shows(index);
  };
  /** Whether a row waits for its frame: one never measured does only at the live end. */
  const waits = (index: number) =>
    live || landed(index) !== null || known.current?.has(keyOf(index)) === true;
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
    frame.current = keyScrolls() ? requestAnimationFrame(take) : null;
    if (frame.current !== null) return;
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
      return withRowsToMeasure(range, (index) => {
        if (holds(index)) return false;
        const key = keyOf(index);
        return taken.current.has(key) || !(waits(index) || waiting.current.has(key));
      });
    },
    measured: (index, moving) => {
      const key = keyOf(index);
      if (moving) opening.current.add(key);
      else opening.current.delete(key);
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
        const was = shown.current.get(key);
        if (was === now) continue;
        shown.current.set(key, now);
        changed.current.add(key);
        measureNow(index, was !== undefined && changedOverWords(was, now));
      }
      watched.current = new Set(still.map(({ key }) => key));
      for (const unsettled of [changed.current, opening.current])
        for (const key of unsettled) {
          if (watched.current.has(key)) continue;
          unsettled.delete(key);
          shown.current.delete(key);
        }
      if (heights === null) return;
      for (let index = 0; index < flowFrom; index += 1) {
        const key = keyOf(index);
        if (waits(index) && !holds(index) && !taken.current.has(key)) waiting.current.add(key);
      }
      if (waiting.current.size > 0) frame.current ??= requestAnimationFrame(take);
    },
  };
}
