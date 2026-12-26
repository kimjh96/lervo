import { OVERSCAN_ROWS, ROWS_A_FRAME } from "./rows-to-mount";

/** What a waiting page does next: rows of it land, from the first of them on, or are measured. */
export type PageStep =
  | { readonly kind: "land"; readonly from: number }
  | { readonly kind: "measure"; readonly rows: readonly number[] }
  | { readonly kind: "wait" };

/**
 * Decides that step for a page whose rows run from `start` to the list's first row, `behind`.
 * `heightOf` answers a row's height, or nothing while none that holds is measured.
 *
 * The rows next to the list are measured first, so what is measured can always land without the
 * rows before it. No row lands unmeasured, however near the reader is (pli_efba0c62).
 *
 * Near the top, every row measured by then lands at once. A landing lays every row in view out anew,
 * and the frame that does takes two: in the release shell 1,345 of 1,380 took more than 25 ms. The
 * wheel goes on meanwhile, so what it has uncovered can show a frame before it is painted. Landed
 * eight rows at a time, a page stopped a reader who wheeled on about ten times (pli_10ab89d2).
 */
export function pageStep(page: {
  readonly start: number;
  readonly behind: number;
  readonly heightOf: (at: number) => number | undefined;
  /** Whether the scroll rests, and how many of the list's rows are above the view. */
  readonly rests: boolean;
  readonly above: number;
}): PageStep {
  const { start, behind, heightOf } = page;
  let from = behind;
  while (from > start && heightOf(from - 1) !== undefined) from -= 1;
  if (from === start && page.rests) return { kind: "land", from };
  if (from < behind && page.above < OVERSCAN_ROWS) return { kind: "land", from };
  if (from === start) return { kind: "wait" };
  const rows: number[] = [];
  for (let at = from - 1; at >= start && rows.length < ROWS_A_FRAME; at -= 1)
    if (heightOf(at) === undefined) rows.push(at);
  return { kind: "measure", rows };
}
