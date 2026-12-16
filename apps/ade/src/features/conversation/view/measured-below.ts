import {
  defaultRangeExtractor,
  type Range,
  type VirtualItem,
  type Virtualizer,
} from "@tanstack/react-virtual";
import type { RefObject } from "react";

/** The key the virtualizer gives a row. */
export type RowKey = ReturnType<Virtualizer<HTMLDivElement, Element>["options"]["getItemKey"]>;

/** How many rows not yet measured below the view a rest mounts at once, nearest first. */
const MEASURED_BELOW_ROWS = 48;

/**
 * The rows the list mounts: the virtualizer's own, and while the reader rests, the nearest
 * `MEASURED_BELOW_ROWS` below them not yet measured. A row below the view moves what the reader
 * reads by its change once it is measured, and a list laid out from its end keeps its place only
 * by writing the scroll, which a scroll in flight does not take: a row skipped by a drag of the
 * scroll bar measured as the reader read down to it and moved them. Measured at rest, it moves the
 * view by its change before the reader scrolls to it, and each measure brings the next rows, so a
 * rest measures every row down to the window's end while the rows that mount stay bounded. The
 * rows not mounted between two that are stand as room in the flow (`gapAbove`).
 */
export function measuredBelow(
  instance: RefObject<Virtualizer<HTMLDivElement, Element> | null>,
  measured: RefObject<ReadonlySet<RowKey>>,
): (range: Range) => number[] {
  // Made again each render, so the virtualizer takes the rows again at the render the reader's
  // rest brings, which leaves its range as it was.
  return (range: Range) => {
    const own = defaultRangeExtractor(range);
    const virtualizer = instance.current;
    const lowest = own[0];
    if (virtualizer === null || virtualizer.isScrolling || lowest === undefined) return own;
    const { getItemKey } = virtualizer.options;
    const below: number[] = [];
    for (let at = lowest - 1; at >= 0 && below.length < MEASURED_BELOW_ROWS; at -= 1)
      if (!measured.current.has(getItemKey(at))) below.push(at);
    return below.length === 0 ? own : [...below.reverse(), ...own];
  };
}

/**
 * The room above the mounted row `rows[at]` of the rows not mounted between it and the next older
 * row that is (`measuredBelow`), which stands in the flow so each row keeps its place.
 */
export function gapAbove(rows: readonly VirtualItem[], at: number): number {
  const row = rows[at];
  const older = rows[at + 1];
  return row === undefined || older === undefined ? 0 : older.start - row.end;
}
