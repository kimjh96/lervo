/** An item the list shows, known by its stable ID. */
interface Shown {
  readonly itemId: string;
}

/**
 * The room under the rows once the newest items the list shows changed from `was` to `now`, before
 * the list commits the change. A later page the window lets go leaves the place of its items in
 * the room, and a later page that lands takes its items' place from the room, never below zero.
 * Every row the list still shows then keeps its place in the list's layout, so the change moves
 * none of them.
 *
 * The view kept the reader's row by measuring how far that row moved after the commit, and a fast
 * read back up unmounted the row in the same commit that let the later page go: nothing measured
 * the page, the room kept one page where two were let go, and the second page landed over the
 * reader's scroll, 11,701 px written while they read back down (CI layout check, 2026-12-15;
 * pli_39f42f88). Counted by item, the room holds the page whatever rows are mounted.
 *
 * `sizeOf` is the height the list lays an item out at: its measured height, else its estimate. An
 * item that lands at its estimate and measures another height moves the rows by the difference,
 * which the view keeps by measuring the row it holds.
 */
export function roomAfterEnd<T extends Shown>(
  room: number,
  was: readonly T[],
  now: readonly T[],
  sizeOf: (item: T) => number,
): number {
  const wasLast = was.at(-1);
  const nowLast = now.at(-1);
  if (wasLast === undefined || nowLast === undefined || wasLast.itemId === nowLast.itemId)
    return room;
  const kept = was.findLastIndex((item) => item.itemId === nowLast.itemId);
  if (kept !== -1) return room + heightOf(was.slice(kept + 1), sizeOf);
  const reached = now.findLastIndex((item) => item.itemId === wasLast.itemId);
  if (reached !== -1) return Math.max(0, room - heightOf(now.slice(reached + 1), sizeOf));
  // The window holds another end altogether, as when it jumps to the live end: no item of one end
  // stands in the other, and the view keeps the reader's row by measuring it.
  return room;
}

const heightOf = <T>(items: readonly T[], sizeOf: (item: T) => number) =>
  items.reduce((total, item) => total + sizeOf(item), 0);
