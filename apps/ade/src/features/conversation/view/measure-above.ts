import { defaultRangeExtractor, type Range, type VirtualItem } from "@tanstack/react-virtual";

/**
 * The rows a list laid out from its end mounts: the view's range, and every row above it that the
 * list has not measured yet. A row measured above the reader moves nothing they read, since the
 * list grows from its end; a row first measured below them moves their line by its height less
 * its estimate. This Mac's WebKit has no scroll anchoring, and the list writes no scroll for a row
 * that changes size (pli_3350f6cc), so the list measures each row while it still stands above the
 * reader: a page that lands above them, or a window that opens at the end, mounts its rows in the
 * commit it shows them. A reader who drags the scroll bar or jumps past rows then finds every row
 * between them and the end already measured.
 *
 * `unmeasured` lists the indices whose rows the list has not measured, read once per window;
 * `measured` tells whether one has been measured since.
 */
export function rangeMeasuringAbove(
  range: Range,
  unmeasured: readonly number[],
  measured: (index: number) => boolean,
): number[] {
  const shown = defaultRangeExtractor(range);
  const last = shown.at(-1) ?? -1;
  const above = unmeasured.filter((index) => index > last && !measured(index));
  return above.length === 0 ? shown : [...shown, ...above];
}

/**
 * The room between a mounted row and the one above it, in reading order, that the rows not mounted
 * between them take: 0 when the two lie next to each other. The rows lie in the flow, so the room
 * stands as a spacer above the row.
 */
export function roomAbove(row: VirtualItem, above: VirtualItem | undefined): number {
  return above === undefined ? 0 : Math.max(0, above.start - row.end);
}
