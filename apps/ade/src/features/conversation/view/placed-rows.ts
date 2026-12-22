import type { ConversationItem } from "@lervo/session-host-contract";
import { type RefObject, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { placedFrom, rowsToMeasure } from "../model/row-placement";

/** How many rows of an earlier page are measured a frame. */
const MEASURED_ROWS_PER_FRAME = 20;

/** The rows the list places, from `from` among the items it shows. */
interface Placement {
  readonly shown: readonly ConversationItem[];
  readonly from: number;
  readonly ids: ReadonlySet<string>;
}

const NO_PLACEMENT: Placement = { shown: [], from: 0, ids: new Set() };
const NO_SIZES: ReadonlyMap<string, number> = new Map();

/**
 * The rows the list places, and the rows it measures before placing them (`placedFrom`). An item
 * that comes above the placed rows is first rendered out of sight and measured, and placed at that
 * height, so mounting it later moves nothing. The heights stay only while the window holds their
 * items.
 */
export function usePlacedRows(shown: readonly ConversationItem[]): {
  /** Where the placed rows start among the items shown. */
  from: number;
  /** A placed row's height as measured before it was placed. */
  sizeOf: (itemId: string) => number | undefined;
  /** The items to measure now, out of sight. */
  measuring: readonly ConversationItem[];
  /** Whether nothing is placed yet, so the measure runs before the first paint. */
  opening: boolean;
  onMeasured: (heights: ReadonlyMap<string, number>) => void;
} {
  const [sizes, setSizes] = useState(NO_SIZES);
  const [placement, setPlacement] = useState(NO_PLACEMENT);
  const measured = (itemId: string) => sizes.has(itemId);
  const from = placedFrom(shown, placement.ids, measured);
  if (placement.shown !== shown || placement.from !== from)
    setPlacement({ shown, from, ids: new Set(shown.slice(from).map((item) => item.itemId)) });
  const opening = shown.length > 0 && from === shown.length;
  const measuring = rowsToMeasure(shown, from, measured, MEASURED_ROWS_PER_FRAME);
  const onMeasured = (heights: ReadonlyMap<string, number>) => {
    const held = new Set(shown.map((item) => item.itemId));
    setSizes((before) => {
      const next = new Map([...before].filter(([itemId]) => held.has(itemId)));
      for (const [itemId, height] of heights) next.set(itemId, height);
      return next;
    });
  };
  return { from, sizeOf: (itemId) => sizes.get(itemId), measuring, opening, onMeasured };
}

/**
 * The one scroll write of a page that lands above the placed rows: in the commit that places it,
 * the view moves by how far the row that was first moved down, the page's measured height and any
 * change of the room above the rows, so the rows the reader sees stay where they were. Nothing
 * else writes the scroll while the reader is above the end.
 */
export function useEarlierLanding(input: {
  rowsBox: RefObject<HTMLElement | null>;
  shown: readonly ConversationItem[];
  from: number;
  /** Where each placed row starts in the list, its index counted from `from`. */
  startOf: (index: number) => number | undefined;
  /** Whether the room above the rows waits for earlier pages. */
  holdsEarlier: boolean;
  scrollBy: (by: number) => void;
}): void {
  const { rowsBox, shown, from, startOf, holdsEarlier, scrollBy } = input;
  const kept = useRef<{ itemId: string; top: number } | null>(null);
  const land = useEffectEvent(() => {
    const box = rowsBox.current;
    if (box === null) return;
    const topOf = (itemId: string) => {
      const at = shown.findIndex((item) => item.itemId === itemId) - from;
      const start = at < 0 ? undefined : startOf(at);
      return start === undefined ? undefined : box.offsetTop + start;
    };
    const before = kept.current;
    const now = before === null ? undefined : topOf(before.itemId);
    if (before !== null && now !== undefined && now !== before.top) scrollBy(now - before.top);
    const first = shown[from]?.itemId;
    const top = first === undefined ? undefined : topOf(first);
    kept.current = first === undefined || top === undefined ? null : { itemId: first, top };
  });
  // Only a change of the placed rows or of the room above them lands a page.
  useLayoutEffect(() => land(), [shown, from, holdsEarlier]);
}
