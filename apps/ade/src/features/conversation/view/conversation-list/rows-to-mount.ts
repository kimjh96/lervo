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

/** The rows a view shows, from the first to the last. */
export interface RowsInView {
  readonly first: number;
  readonly last: number;
}

/** The rows of `mounted` and those of `told`, in order. */
export function withRowsTold(mounted: number[], told: RowsInView | null): number[] {
  if (told === null) return mounted;
  const rows = new Set(mounted);
  for (let index = told.first; index <= told.last; index += 1) rows.add(index);
  return [...rows].sort((one, other) => one - other);
}

/**
 * Where a mounted row lies: in the flow of the rows around the view; `apart`, at its own place, when
 * only the place told shows it (`withRowsTold`); or `aside`, unseen, when it is there to be measured.
 */
export type RowLies = "flow" | "apart" | "aside";

export function rowLies(
  index: number,
  view: { readonly startIndex: number; readonly endIndex: number } | null,
  overscan: number,
  told: RowsInView | null,
): RowLies {
  const first = firstInFlow(view, overscan);
  const isTold = told !== null && index >= told.first && index <= told.last;
  if (isTold && (index < first || index > (view?.endIndex ?? index) + overscan)) return "apart";
  return index < first ? "aside" : "flow";
}

/**
 * Whether a row that arrives opens its space, as every item that comes to a list does, or takes it
 * at once. What opens above the first row in view would move the rows being read in each frame until
 * the list corrected it, and nobody sees it open, so it does so only where the view follows the end.
 */
export function opensItsSpace(
  lies: RowLies,
  index: number,
  view: { readonly startIndex: number } | null,
  live: boolean,
): boolean {
  return lies === "flow" && (live || index >= (view?.startIndex ?? 0));
}

/** The rows as the list was last drawn: those the view showed, and where each mounted one starts. */
export interface DrawnRows {
  readonly view: { readonly startIndex: number; readonly endIndex: number } | null;
  readonly starts: ReadonlyMap<string | number | bigint, number>;
}

/**
 * Whether the rows drawn can stand for the list as it is now until it is drawn again: they hold every
 * row that `view` shows, and none of them starts elsewhere among the rows to mount now.
 */
export function drawnFor(
  view: { readonly startIndex: number; readonly endIndex: number } | null,
  rows: readonly { readonly key: string | number | bigint; readonly start: number }[],
  drawn: DrawnRows,
  overscan: number,
): boolean {
  if (view === null) return true;
  if (drawn.view === null) return false;
  if (view.startIndex < firstInFlow(drawn.view, overscan)) return false;
  if (view.endIndex > drawn.view.endIndex + overscan) return false;
  return rows.every(({ key, start }) => (drawn.starts.get(key) ?? start) === start);
}

/** The first of the rows around the view: every mounted row before it is there to be measured. */
export function firstInFlow(
  view: { readonly startIndex: number } | null,
  overscan: number,
): number {
  return Math.max(0, (view?.startIndex ?? 0) - overscan);
}
