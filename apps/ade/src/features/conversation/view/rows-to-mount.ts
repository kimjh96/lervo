import { defaultRangeExtractor, type Range } from "@tanstack/react-virtual";

/** How many rows mount past each edge of the view. */
export const OVERSCAN_ROWS = 8;
/** How many rows are measured aside in one frame, few enough to leave the frame on time. */
export const ROWS_A_FRAME = 4;

/**
 * The rows to mount: those around the view, and those above them that `toMeasure` names, which the
 * list lays aside, out of the flow of those in view (`firstInFlow`).
 */
export function withRowsToMeasure(range: Range, toMeasure: (index: number) => boolean): number[] {
  const around = defaultRangeExtractor(range);
  const above: number[] = [];
  for (let index = 0; index < (around[0] ?? 0); index += 1) if (toMeasure(index)) above.push(index);
  return [...above, ...around];
}

/** The first of the rows around the view: every mounted row before it is there to be measured. */
export function firstInFlow(
  view: { readonly startIndex: number } | null,
  overscan: number,
): number {
  return Math.max(0, (view?.startIndex ?? 0) - overscan);
}
