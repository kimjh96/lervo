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
 * Away from the live end, the rows of a page that lands are measured in the frame it lands in, so
 * the reader's place moves once, by the page's true height. They unmount in the same frame, so none
 * paints.
 *
 * At the live end what lands can be a whole window: the one a conversation opens with, or the pages
 * of every agent in a room. Those rows wait, and a few are measured in each frame, the nearest to
 * the view first. Measured in one frame, 600 of them held it for about 0.4 s (pli_e67cf4bc). The
 * rows still waiting as the reader leaves the end keep that pace. A reader who wheels to the top
 * without a pause before they are measured is still pulled back there (conversation-scroll.md).
 *
 * `committed` is told of each commit's rows: the heights measured so far once the list has settled
 * at its end, and null before, when only the rows around the view mount.
 */
export function useMeasuredAbove(
  live: boolean,
  count: number,
  keyOf: (index: number) => Key,
): {
  rangeExtractor: (range: Range) => number[];
  committed: (heights: Heights | null) => void;
} {
  const [, render] = useReducer((renders: number) => renders + 1, 0);
  const measured = useRef<Heights | null>(null);
  /** The rows that wait for their frame, and those whose frame has come. */
  const waiting = useRef(new Set<Key>());
  const taken = useRef(new Set<Key>());
  const frame = useRef<number | null>(null);
  /** The rows as last committed, which the frame after it takes from. */
  const rows = useRef({ count, keyOf });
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
      if (!waiting.current.delete(key) || measured.current?.has(key) === true) continue;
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
      const heights = measured.current;
      if (heights === null) return defaultRangeExtractor(range);
      return withRowsToMeasure(range, (index) => {
        const key = keyOf(index);
        if (heights.has(key)) return false;
        return taken.current.has(key) || !(live || waiting.current.has(key));
      });
    },
    committed: (heights) => {
      measured.current = heights;
      rows.current = { count, keyOf };
      if (heights === null) return;
      if (live)
        for (let index = 0; index < count; index += 1) {
          const key = keyOf(index);
          if (!heights.has(key) && !taken.current.has(key)) waiting.current.add(key);
        }
      if (waiting.current.size > 0) frame.current ??= requestAnimationFrame(take);
    },
  };
}
