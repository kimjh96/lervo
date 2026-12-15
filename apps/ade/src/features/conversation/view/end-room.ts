/** An item the list shows, known by its stable ID. */
interface Shown {
  readonly itemId: string;
}

/**
 * How the height the list keeps below the newest items it shows changes once those items changed
 * from `was` to `now`, before the list commits the change: a later page the window lets go adds its
 * items' heights, and a later page that lands takes its items' heights away. Null when the window
 * holds another end altogether, as when it jumps to the live end: no item of one end stands in the
 * other, and the view keeps the reader's row by measuring it.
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
function endShift<T extends Shown>(
  was: readonly T[],
  now: readonly T[],
  sizeOf: (item: T) => number,
): number | null {
  const wasLast = was.at(-1);
  const nowLast = now.at(-1);
  if (wasLast === undefined || nowLast === undefined || wasLast.itemId === nowLast.itemId) return 0;
  const kept = was.findLastIndex((item) => item.itemId === nowLast.itemId);
  if (kept !== -1) return heightOf(was.slice(kept + 1), sizeOf);
  const reached = now.findLastIndex((item) => item.itemId === wasLast.itemId);
  if (reached !== -1) return -heightOf(now.slice(reached + 1), sizeOf);
  return null;
}

/**
 * The room in the render that shows `now`, where the list showed `was` at its last render. While
 * the view follows the live end (`following`), the window holds that end and no later page waits
 * below it, so the room stays; otherwise a change at the newest end changes it by its items
 * (`endShift`).
 */
export function roomOnRender<T extends Shown>(input: {
  readonly room: number;
  readonly was: readonly T[];
  readonly now: readonly T[];
  readonly sizeOf: (item: T) => number;
  readonly following: boolean;
}): number {
  if (input.following) return input.room;
  const shift = endShift(input.was, input.now, input.sizeOf);
  return shift === null ? input.room : Math.max(0, input.room + shift);
}

/**
 * The place of the later items the window let go, in the render that shows `now`, where the list
 * showed `was` at its last render and the place was `place`. The room under the rows holds this
 * place for the pages to land into again, and it takes back each row below the reader that grows
 * while they scroll: a room with nothing besides this place gave part of it to such a row, and the
 * page landed that much taller than the room, 31.5 px written over the reader's scroll as they read
 * down (layout check under load, 1 of 3 runs, 2026-12-15; pli_39f42f88). So the view counts the
 * place apart from the room, and the room returns at rest to the place plus the window's own room.
 *
 * While the view follows the live end, or once the window holds another end altogether, no later
 * item waits for the place.
 */
export function letGoOnRender<T extends Shown>(input: {
  readonly place: number;
  readonly was: readonly T[];
  readonly now: readonly T[];
  readonly sizeOf: (item: T) => number;
  readonly following: boolean;
}): number {
  if (input.following) return 0;
  const shift = endShift(input.was, input.now, input.sizeOf);
  return shift === null ? 0 : Math.max(0, input.place + shift);
}

/**
 * The room the window keeps under its rows at rest. Under a window that ends before the live end
 * (`base` above zero), that is the place of the later items it let go (`letGo`, from
 * `letGoOnRender`) and its own room for the rows below the reader that grow while they scroll. A
 * window that holds the live end has no later items to keep a place for.
 */
export function roomAtRest(input: { readonly base: number; readonly letGo: number }): number {
  return input.base > 0 ? input.base + input.letGo : 0;
}

/**
 * The room once a commit left no row held, so nothing measured a move, as when a fast read back up
 * unmounted the reader's row in the commit that let a later page go. Under a window that ends
 * before the live end (`base` above zero), the room keeps the place of the pages the window let go
 * and only grows to `base` at rest: returned to `base`, it gave a page's place away, and that page
 * landed over the reader's scroll as they read back down (11,701 px, CI layout check at 9d5430c03;
 * pli_39f42f88). Under a window that holds the live end, the room returns at rest once it lies
 * within one view below the reader (`near`).
 */
export function roomUnheld(input: {
  readonly room: number;
  readonly base: number;
  readonly resting: boolean;
  readonly near: boolean;
}): number {
  const { room, base } = input;
  if (!input.resting) return room;
  const returns = base > 0 ? room < base : input.near;
  return returns ? base : room;
}

const heightOf = <T>(items: readonly T[], sizeOf: (item: T) => number) =>
  items.reduce((total, item) => total + sizeOf(item), 0);
