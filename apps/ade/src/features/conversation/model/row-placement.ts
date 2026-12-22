/** An item the list places by its ID. */
interface Placed {
  readonly itemId: string;
}

/**
 * Where the list starts among the items it shows. Items that come before every item the list
 * placed, as an earlier page or the first window, wait until each of them is measured, and then
 * all of them are placed at once: a row placed above the reader at its measured height moves
 * nothing when it mounts, and the reader's place changes by one scroll write for the whole page.
 * Items after a placed item, as the live end and later pages bring them, are placed at once:
 * they land below the reader, where their height moves nothing above them.
 */
export function placedFrom(
  shown: readonly Placed[],
  placedBefore: ReadonlySet<string>,
  measured: (itemId: string) => boolean,
): number {
  const kept = shown.findIndex((item) => placedBefore.has(item.itemId));
  const waiting = kept === -1 ? shown.length : kept;
  for (let at = 0; at < waiting; at += 1) {
    const item = shown[at];
    if (item !== undefined && !measured(item.itemId)) return waiting;
  }
  return 0;
}

/**
 * The items to measure next, among those before `from`: every one when nothing is placed yet, so
 * the list shows once, settled; otherwise at most `batch`, the nearest the placed rows first, so a
 * page that lands while the reader scrolls renders a few rows a frame instead of a page at once.
 */
export function rowsToMeasure<T extends Placed>(
  shown: readonly T[],
  from: number,
  measured: (itemId: string) => boolean,
  batch: number,
): readonly T[] {
  const waiting = shown.slice(0, from).filter((item) => !measured(item.itemId));
  return from === shown.length ? waiting : waiting.slice(-batch);
}
