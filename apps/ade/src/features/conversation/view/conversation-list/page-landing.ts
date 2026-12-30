import { useEffect, useMemo, useRef, useState } from "react";

import type { HeldWords } from "../../model/held-words";
import { rowOf, type WindowItem } from "../../model/row-names";
import { laidOutHeight } from "./growth-in-frame";
import { estimatedRowHeight } from "./row-estimate";
import { firstSettledRow } from "./shown-rows";
import { opensFrom, pageStep, standsFrom } from "./waiting-page";

/** A row of a waiting page, mounted to be measured: `index` counts back from the first row shown. */
export interface WaitingRow {
  readonly key: string;
  readonly index: number;
  readonly start?: undefined;
}

/**
 * Holds rows that come above the list beside it until they are measured, so the list holds no
 * estimate above the reader. WebKit takes no correction of one while the wheel runs, and the
 * virtualizer wrote their sum at the top, which pulled the rows back (pli_32ab2aa4).
 *
 * An earlier page waits so. Measured in the frame it landed in, its rows made that frame 32 to 60 ms
 * long, often while the wheel ran (pli_3376eb5c). Its rows are measured a few a frame, laid aside,
 * and it lands once they are and the scroll rests. A reader who comes near the top first gets every
 * row measured by then, the nearest ones, at once (`pageStep`); the rest wait on. No row lands
 * unmeasured: the whole page did there, and the frame that measured its 166 and 256 rows took 65 and
 * 103 ms (pli_efba0c62).
 *
 * The window a list opens with waits too, but for the rows around the view (`opensFrom`): it can hold
 * 600, which take 2.5 s to measure, and a reader who wheeled up before then met their estimates. At
 * the live end what is measured lands each time the scroll rests.
 *
 * A row's height holds for the width it was measured at too (`shows`). A page measured before the
 * window was resized landed with the heights of the old width, and each was corrected as the reader
 * came to it.
 *
 * While it waits, the list starts from the row it started from before, and `behind` counts the
 * page's items with those the window keeps only as context.
 */
export function usePageLanding(
  window: {
    readonly items: readonly WindowItem[];
    readonly hasEarlier: boolean;
    readonly hasLater: boolean;
  },
  live: boolean,
  /** How tall the view is: 0 before it mounts, when no list opens yet. */
  viewHeight: number,
  /** The items that show nothing any more (`useOver`). */
  over: ReadonlySet<string>,
  /** The words that fold under a held answer. */
  held: HeldWords,
  /** What the row of `items[at]` shows and at what width, which its height holds for. */
  shows: (at: number) => number,
): {
  shown: readonly WindowItem[];
  behind: number;
  /** Whether rows wait. */
  waits: boolean;
  /** The waiting page's rows to mount now. */
  rows: readonly WaitingRow[];
  measure: (node: HTMLElement | null) => void;
  /** The height measured of an item before it landed, until the list measures it itself. */
  heightOf: (row: string) => number | undefined;
  /** Whether that height is still that of what the row of `items[at]` shows, or null without one. */
  landed: (at: number) => "holds" | "stale" | null;
  /** Told of each item the list measures itself. */
  taken: (row: string | undefined) => void;
  /** Told after each commit whether the scroll rests, and how many rows are above the view. */
  committed: (rests: boolean, above: number) => void;
} {
  const { items, hasLater } = window;
  const start = useMemo(() => firstSettledRow(window, over), [window, over]);
  const [last, setLast] = useState<readonly WindowItem[]>(NO_ITEMS);
  const begins = useMemo(() => {
    const stood = standsFrom(items, last);
    if (stood !== -1 || hasLater) return stood;
    const estimate = (at: number) => {
      const item = items[at];
      return item === undefined ? 0 : estimatedRowHeight(item, over, held);
    };
    return opensFrom({ start, count: items.length, viewHeight, estimate });
  }, [items, last, hasLater, start, viewHeight, over, held]);
  const behind = Math.max(start, begins);
  const waits = behind > start;
  const shown = useMemo(() => items.slice(behind), [items, behind]);
  if (viewHeight > 0 && shown !== last) setLast(shown);

  const [mounts, setMounts] = useState<ReadonlySet<string>>(NO_ROWS);
  const ahead = useRef(new Map<string, { height: number; shows: number }>());
  const frame = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    },
    [],
  );
  const rowAt = (at: number) => {
    const item = items[at];
    return item === undefined ? undefined : rowOf(item);
  };
  const landed = (at: number) => {
    const known = ahead.current.get(rowAt(at) ?? "");
    if (known === undefined) return null;
    return known.shows === shows(at) ? "holds" : "stale";
  };
  const rows: WaitingRow[] = [];
  if (waits)
    for (let at = start; at < behind; at += 1) {
      const key = rowAt(at);
      if (key !== undefined && mounts.has(key)) rows.push({ key, index: at - behind });
    }
  return {
    shown,
    behind,
    waits,
    rows,
    measure: (node) => {
      const at = behind + Number(node?.dataset["index"]);
      const row = rowAt(at);
      if (node !== null && row !== undefined)
        ahead.current.set(row, { height: laidOutHeight(node), shows: shows(at) });
    },
    heightOf: (row) => ahead.current.get(row)?.height,
    landed,
    taken: (row) => {
      if (row !== undefined) ahead.current.delete(row);
    },
    committed: (rests, above) => {
      if (!waits) return;
      const step = pageStep({
        start,
        behind,
        heightOf: (at) =>
          landed(at) === "holds" ? ahead.current.get(rowAt(at) ?? "")?.height : undefined,
        rests,
        live,
        above,
      });
      if (step.kind === "land") setLast(items.slice(step.from));
      if (step.kind !== "measure") return;
      const next = new Set(step.rows.flatMap((at) => rowAt(at) ?? []));
      frame.current ??= requestAnimationFrame(() => {
        frame.current = null;
        setMounts(next);
      });
    },
  };
}

/** No item, as before the list opens. */
const NO_ITEMS: readonly WindowItem[] = [];
/** No row. */
const NO_ROWS: ReadonlySet<string> = new Set();
