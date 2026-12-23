import type { ConversationItem } from "@lervo/session-host-contract";
import { useEffect, useMemo, useRef, useState } from "react";

import { laidOutHeight } from "./growth-in-frame";
import { firstWholeTurn } from "./shown-rows";

/** How many rows of a waiting page are measured in one frame, few enough to leave it on time. */
const ROWS_A_FRAME = 4;
/** How many viewports from the list's top a waiting page lands at once, so no reader meets the top. */
const NEAR_VIEWPORTS = 1;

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
 * top first gets it there and then, as it is. At the live end a page lands at once: the view holds
 * the end, and the list paces the measuring itself (`useMeasuredAbove`).
 *
 * A row's height holds for the width it was measured at. A page measured before the window was
 * resized landed with the heights of the old width, and each was corrected as the reader came to it.
 *
 * While it waits, the list starts from the row it started from before, and `behind` counts the
 * page's items with those the window keeps only as context.
 */
export function usePageLanding(
  window: { readonly items: readonly ConversationItem[]; readonly hasEarlier: boolean },
  live: boolean,
  /** What the row of `items[at]` shows, which its height holds for. */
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
  /** Told after each commit whether the scroll rests, where it is, and the view's size. */
  committed: (rests: boolean, offset: number, view: { height: number; width: number }) => void;
} {
  const { items } = window;
  const whole = useMemo(() => firstWholeTurn(window), [window]);
  const [top, setTop] = useState<string | undefined>(undefined);
  const stood = useMemo(() => items.findIndex(({ itemId }) => itemId === top), [items, top]);
  const waits = !live && stood > whole;
  const behind = waits ? stood : whole;
  const first = items[behind]?.itemId;
  if (first !== top) setTop(first);
  const shown = useMemo(() => items.slice(behind), [items, behind]);

  const [mounts, setMounts] = useState<ReadonlySet<string>>(NO_ROWS);
  const ahead = useRef(new Map<string, { height: number; shows: string }>());
  /** The view's width that the heights in `ahead` hold for. */
  const wide = useRef(0);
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
    for (let at = whole; at < behind; at += 1) {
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
    committed: (rests, offset, { height, width }) => {
      if (wide.current !== width) ahead.current.clear();
      wide.current = width;
      if (!waits) return;
      const next = new Set<string>();
      for (let at = behind - 1; at >= whole && next.size < ROWS_A_FRAME; at -= 1) {
        const itemId = items[at]?.itemId;
        if (itemId !== undefined && !holds(at)) next.add(itemId);
      }
      if (offset < height * NEAR_VIEWPORTS || (rests && next.size === 0))
        setTop(items[whole]?.itemId);
      else if (next.size > 0)
        frame.current ??= requestAnimationFrame(() => {
          frame.current = null;
          setMounts(next);
        });
    },
  };
}

/** No row. */
const NO_ROWS: ReadonlySet<string> = new Set();
