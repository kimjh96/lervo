import type { Virtualizer } from "@tanstack/react-virtual";

/**
 * A conversation row's height as the virtualizer keeps it, exact to the fraction: the virtualizer's
 * own measure rounds it, so a 44.64 px reply counted as 45 and the conversation's end stood 20.36 px
 * over the working line instead of 20 (pli_ddb19275).
 *
 * A resize brings the row's border box, which is read as it is. Without one, the virtualizer is
 * measuring every mounted row as React hands it back on a render; a row it has measured already
 * keeps that height, because its resize observer reports any change, and reading the layout of
 * every row on every render forces layout once per row. Only a row not yet measured reads its box.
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
