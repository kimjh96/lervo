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
  if (shift === null) return input.room;
  // A page let go adds to the room wherever it stands, below zero as well (`keptPlace`); a page
  // that lands takes no more than the room has above zero.
  return shift >= 0 ? input.room + shift : Math.max(0, input.room + shift);
}

/**
 * The place of the later items the window let go, in the render that shows `now`, where the list
 * showed `was` at its last render and the place was `place`. The room under the rows holds this
 * place for the pages to land into again, and it takes back each row below the reader that grows
 * while they scroll, so the room can hold less than a page's place: that page waits for the
 * reader's rest (`landsWhole`), and the room returns at rest to the place.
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
 * Whether the room under the rows takes the change at the newest end from `was` to `now` whole, so
 * the list can commit it below a reader who scrolls and move no row. A page the room cannot take
 * whole waits for their rest, where one write keeps their row (`keptPlace`). So does a page that
 * leaves room under a window that keeps no place after it (`keeps`), as the last page under rows
 * that shrank: that room lies below the live end, where only a write takes it back.
 *
 * The room once also kept the window's own guess besides the place of the pages it let go, one and
 * a half views, for the later items it never held. What the guess did not spend stayed below the
 * live end once the last page landed, and only a write could take it back: 1,318.5 px written over
 * the reader's scroll as they read down to the end, in 5 of 5 runs with no rest between the landing
 * and the write (layout check, 2026-12-15; Bora on #1678). The room now holds only heights the list
 * knows, and what it does not know lands where nothing scrolls.
 */
export function landsWhole<T extends Shown>(input: {
  readonly room: number;
  /** Whether the window keeps the place of later items after the change (`letGoOnRender`). */
  readonly keeps: boolean;
  readonly was: readonly T[];
  readonly now: readonly T[];
  readonly sizeOf: (item: T) => number;
}): boolean {
  const shift = endShift(input.was, input.now, input.sizeOf);
  if (shift === null) return true;
  // The room takes a change that leaves it at zero or more, or no lower than it stood: a room the
  // reader spent below zero into the rows not mounted below them (`keptPlace`) takes a page at the
  // window's other end, or a later page let go, as it took them at zero.
  const left = input.room + shift;
  return left >= Math.min(0, input.room) && (input.keeps || left < 1);
}

/**
 * The room once a commit left no row held, so nothing measured a move, as when a fast read back up
 * unmounted the reader's row in the commit that let a later page go. `base` is the room the window
 * keeps at rest, the place of the later pages it let go. The room keeps every pixel of that place
 * and only grows to `base` at rest: returned to `base` at once, it gave a page's place away, and
 * that page landed over the reader's scroll as they read back down (11,701 px, CI layout check at
 * 9d5430c03; pli_39f42f88). Under a window that holds the live end, the room returns at rest, as
 * it does with a row held (`keptPlace`).
 */
export function roomUnheld(input: {
  readonly room: number;
  readonly base: number;
  readonly resting: boolean;
}): number {
  const { room, base } = input;
  if (!input.resting) return room;
  return base > 0 && room >= base ? room : base;
}

const heightOf = <T>(items: readonly T[], sizeOf: (item: T) => number) =>
  items.reduce((total, item) => total + sizeOf(item), 0);
