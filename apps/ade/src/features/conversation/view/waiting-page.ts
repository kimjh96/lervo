import { OVERSCAN_ROWS, ROWS_A_FRAME } from "./rows-to-mount";

/** What a waiting page does next: rows of it land, from the first of them on, or are measured. */
export type PageStep =
  | { readonly kind: "land"; readonly from: number }
  | { readonly kind: "measure"; readonly rows: readonly number[] }
  | { readonly kind: "wait" };

/**
 * Decides that step for a page whose rows run from `whole` to the list's first row, `behind`.
 * `heightOf` answers a row's height, or nothing while none that holds is measured.
 *
 * The rows next to the list are measured first, so what is measured can always land without the
 * rows before it. No row lands unmeasured, however near the reader is (pli_efba0c62).
 *
 * Near the top, rows land until the view has as many above it as mount past its edge, and no more
 * until it has fewer. A reader who wheels on is back at the top before the list knows, and the list
 * holds what it lands while the wheel runs, so the view can stand at the old place or the new one.
 * With no more rows than that between the two, the rows at both are mounted; with more, the view
 * had none for those frames (pli_e6211574).
 */
export function pageStep(page: {
  readonly whole: number;
  readonly behind: number;
  readonly heightOf: (at: number) => number | undefined;
  /** Whether the scroll rests, and how many of the list's rows are above the view. */
  readonly rests: boolean;
  readonly above: number;
}): PageStep {
  const { whole, behind, heightOf } = page;
  let from = behind;
  while (from > whole && heightOf(from - 1) !== undefined) from -= 1;
  if (from === whole && page.rests) return { kind: "land", from };
  const part = Math.max(from, behind - Math.max(0, OVERSCAN_ROWS - page.above));
  if (part < behind) return { kind: "land", from: part };
  if (from === whole) return { kind: "wait" };
  const rows: number[] = [];
  for (let at = from - 1; at >= whole && rows.length < ROWS_A_FRAME; at -= 1)
    if (heightOf(at) === undefined) rows.push(at);
  return { kind: "measure", rows };
}
