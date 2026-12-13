import type { Virtualizer } from "@tanstack/react-virtual";

/**
 * A conversation row's height as the virtualizer keeps it, exact to the fraction: the virtualizer's
 * own measure rounds it, so a 44.64 px reply counted as 45 and the conversation's end stood 20.36 px
 * over the working line instead of 20 (pli_ddb19275).
 *
 * A resize brings the row's border box, which is read as it is. Without one, the virtualizer is
 * measuring a row React hands it back as it mounts; a row it has measured already keeps that
 * height, because the list measures its rendered rows again in each commit (`measureRenderedRows`).
 * Only a row not yet measured reads its box.
 */
export function exactRowHeight<Item extends Element>(
  element: Item,
  entry: ResizeObserverEntry | undefined,
  instance: Virtualizer<HTMLDivElement, Item>,
): number {
  const box = entry?.borderBoxSize[0];
  if (box !== undefined) return box.blockSize;
  if (entry === undefined) {
    const measured = instance.itemSizeCache.get(
      instance.options.getItemKey(instance.indexFromElement(element)),
    );
    if (measured !== undefined) return measured;
  }
  return element.getBoundingClientRect().height;
}

/**
 * Brings the virtualizer the height of every row the list renders, in the commit that rendered it.
 *
 * A row's height can change in a commit that mounts no row of its own: a reply that arrives at the
 * live end takes the conversation's last row from the reply before it, whose room below it comes
 * back (`data-last`), and an item that changes renders its row again in place. The row's resize
 * observer reports that height only at the next frame's rendering, after the input the frame
 * handles first: under load, a reader's wheel came in that frame, and the scroll write that keeps
 * their place against the 14 px landed in their first scroll frame (pli_c053a5bb). Measured in the
 * commit, the change and its write land together, in the task that made them.
 *
 * Every height is read before any is applied, since applying one can write the scroll. A row not
 * yet measured is left to its own mount.
 */
export function measureRenderedRows<Item extends Element>(
  list: Virtualizer<HTMLDivElement, Item>,
): void {
  const changed: [index: number, height: number][] = [];
  for (const [key, element] of list.elementsCache) {
    const known = list.itemSizeCache.get(key);
    if (known === undefined || !element.isConnected) continue;
    const height = element.getBoundingClientRect().height;
    if (height !== known) changed.push([list.indexFromElement(element), height]);
  }
  for (const [index, height] of changed) list.resizeItem(index, height);
}
