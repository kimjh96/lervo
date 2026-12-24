import type { ConversationItem } from "@lervo/session-host-contract";
import { useEffect, useMemo, useRef, useState } from "react";

import { laidOutHeight } from "./growth-in-frame";
import { firstSettledRow } from "./shown-rows";
import { pageStep } from "./waiting-page";

/** A row of a waiting page, mounted to be measured: `index` counts back from the first row shown. */
export interface WaitingRow {
  readonly key: string;
  readonly index: number;
  readonly start?: undefined;
}

/**
 * Holds an earlier page beside the list until it can land unnoticed. Measured in the frame it lands
 * in, its rows made that frame 32 to 60 ms long, often while the wheel ran (pli_3376eb5c).
 *
 * So a page that comes while the reader is away from the live end waits. Its rows are measured a few
 * a frame, laid aside, and it lands once they are and the scroll rests. A reader who comes near the
 * top first gets the rows measured by then, the nearest ones, a few at a time (`pageStep`); the rest
 * wait on. No row lands unmeasured: the whole page did there, and the frame that measured its 166 and
 * 256 rows took 65 and 103 ms (pli_efba0c62). At the live end a page lands at once: the view holds
 * the end, and the list paces the measuring itself (`useMeasuredAbove`).
 *
 * A row's height holds for the width it was measured at too (`shows`). A page measured before the
 * window was resized landed with the heights of the old width, and each was corrected as the reader
 * came to it.
 *
 * While it waits, the list starts from the row it started from before, and `behind` counts the
 * page's items with those the window keeps only as context.
 */
export function usePageLanding(
  window: { readonly items: readonly ConversationItem[]; readonly hasEarlier: boolean },
  live: boolean,
  /** The items that show nothing any more (`useOver`). */
  over: ReadonlySet<string>,
  /** What the row of `items[at]` shows and at what width, which its height holds for. */
  shows: (at: number) => string,
): {
  shown: readonly ConversationItem[];
  behind: number;
  /** Whether a page waits. */
  waits: boolean;
  /** The waiting page's rows to mount now. */
  rows: readonly WaitingRow[];
  measure: (node: HTMLElement | null) => void;
  /** The height measured of an item before it landed, until the list measures it itself. */
  heightOf: (itemId: string) => number | undefined;
  /** Whether that height is still that of what the row of `items[at]` shows. */
  holds: (at: number) => boolean;
  /** Told of each item the list measures itself. */
  taken: (itemId: string | undefined) => void;
  /** Told after each commit whether the scroll rests, and how many rows are above the view. */
  committed: (rests: boolean, above: number) => void;
} {
  const { items } = window;
  const start = useMemo(() => firstSettledRow(window, over), [window, over]);
  const [top, setTop] = useState<string | undefined>(undefined);
  const stood = useMemo(() => items.findIndex(({ itemId }) => itemId === top), [items, top]);
  const waits = !live && stood > start;
  const behind = waits ? stood : start;
  const first = items[behind]?.itemId;
  if (first !== top) setTop(first);
  const shown = useMemo(() => items.slice(behind), [items, behind]);

  const [mounts, setMounts] = useState<ReadonlySet<string>>(NO_ROWS);
  const ahead = useRef(new Map<string, { height: number; shows: string }>());
  const frame = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    },
    [],
  );
  const holds = (at: number) => {
    const known = ahead.current.get(items[at]?.itemId ?? "");
    return known !== undefined && known.shows === shows(at);
  };
  const rows: WaitingRow[] = [];
  if (waits)
    for (let at = start; at < behind; at += 1) {
      const key = items[at]?.itemId;
      if (key !== undefined && mounts.has(key)) rows.push({ key, index: at - behind });
    }
  return {
    shown,
    behind,
    waits,
    rows,
    measure: (node) => {
      const at = behind + Number(node?.dataset["index"]);
      const itemId = items[at]?.itemId;
      if (node !== null && itemId !== undefined)
        ahead.current.set(itemId, { height: laidOutHeight(node), shows: shows(at) });
    },
    heightOf: (itemId) => ahead.current.get(itemId)?.height,
    holds,
    taken: (itemId) => {
      if (itemId !== undefined) ahead.current.delete(itemId);
    },
    committed: (rests, above) => {
      if (!waits) return;
      const step = pageStep({
        start,
        behind,
        heightOf: (at) =>
          holds(at) ? ahead.current.get(items[at]?.itemId ?? "")?.height : undefined,
        rests,
        above,
      });
      if (step.kind === "land") setTop(items[step.from]?.itemId);
      if (step.kind !== "measure") return;
      const next = new Set(step.rows.flatMap((at) => items[at]?.itemId ?? []));
      frame.current ??= requestAnimationFrame(() => {
        frame.current = null;
        setMounts(next);
      });
    },
  };
}

/** No row. */
const NO_ROWS: ReadonlySet<string> = new Set();
