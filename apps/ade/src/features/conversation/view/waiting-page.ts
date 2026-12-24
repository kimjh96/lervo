import { ROWS_A_FRAME } from "./rows-to-mount";

/**
 * How many viewports from the list's top a reader gets what is measured of a waiting page, and how
 * many it must fill by then: it takes them back out of that reach, so it lands once for each.
 */
const NEAR_VIEWPORTS = 1;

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
 */
export function pageStep(page: {
  readonly whole: number;
  readonly behind: number;
  readonly heightOf: (at: number) => number | undefined;
  /** Whether the scroll rests, where it is, and the view's height. */
  readonly rests: boolean;
  readonly offset: number;
  readonly view: number;
}): PageStep {
  const { whole, behind, heightOf } = page;
  let from = behind;
  let filled = 0;
  while (from > whole) {
    const height = heightOf(from - 1);
    if (height === undefined) break;
    from -= 1;
    filled += height;
  }
  const reach = page.view * NEAR_VIEWPORTS;
  const near = page.offset < reach;
  if (from === whole) return page.rests || near ? { kind: "land", from } : { kind: "wait" };
  if (near && filled >= reach) return { kind: "land", from };
  const rows: number[] = [];
  for (let at = from - 1; at >= whole && rows.length < ROWS_A_FRAME; at -= 1)
    if (heightOf(at) === undefined) rows.push(at);
  return { kind: "measure", rows };
}
