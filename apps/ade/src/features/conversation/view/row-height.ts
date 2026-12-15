import type { Virtualizer } from "@tanstack/react-virtual";

/**
 * A conversation row's height as the virtualizer keeps it, exact to the fraction: the virtualizer's
 * own measure rounds it, so a 44.64 px reply counted as 45 and the conversation's end stood 20.36 px
 * over the working line instead of 20 (pli_ddb19275).
 *
 * A resize brings the row's border box, which is read as it is. Without one, the virtualizer is
 * measuring a row React hands it back as it mounts; a row it has measured already keeps that
 * height, because the list measures its rendered rows again in each commit (`measureRenderedRows`).
 * Only a row not yet measured reads its layout height (`layoutHeight`).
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
  return layoutHeight(element);
}

/**
 * A row's height as layout gave it, the same number its resize observer reports.
 *
 * A bounding rect is not that number: on Linux WebKit, far down a 3000-row conversation (scroll height about 290770 px), it rounds a row's height to 1/32 px
 * (93.90625 where layout gave 93.9375), while the resize observer brings 93.9375. Read from the rect,
 * each commit wrote one height and each resize the other, past 2995 corrections, until React stopped
 * at its update depth (error #185) and unmounted the app (CI runs 49142349414 and 49145061731,
 * pli_c053a5bb). Rows are `box-sizing: border-box`, so the computed height is their border box.
 */
function layoutHeight(element: Element): number {
  const view = element.ownerDocument.defaultView;
  if (view === null) throw new Error("A conversation row has no window to read its layout from.");
  return Number.parseFloat(view.getComputedStyle(element).height);
}

/**
 * Brings the virtualizer the height of every row the list renders, in the commit that rendered it.
 *
 * A row's height can change in a commit that mounts no row of its own: a reply that arrives at the
 * live end takes the conversation's last row from the reply before it, whose room below it comes
 * back (`data-last`), and an item that changes renders its row again in place. The row's resize
 * observer reports that height only at the next frame's rendering, after the input the frame
 * handles first, and until then the spacers and the dropped rows' room stood for the old height.
 * Measured in the commit, the list's sizes agree with what it laid out in the task that made them.
 *
 * A row that mounts while the reader scrolls is measured here too. The virtualizer measures a row
 * as it mounts only while no scroll is under way, and leaves it to the row's resize observer
 * otherwise; until that observer reports, the list's sizes held the row's estimate while the
 * browser laid it out at its own height. A later page that landed during a scroll then mounted
 * rows at 318 px estimates that laid out at 191.2 px, each row that mounted or unmounted moved the
 * rows below it by the difference, and the room that kept the reader's place took each move back
 * and chose another range, until React stopped at its update depth (error #185, pli_39f42f88). Such a
 * row is measured through the virtualizer's own measure (`rowsAhead`), so it is noted as laid out
 * and watched in the view like a row measured as it mounts.
 *
 * Every height is read before any is applied.
 */
export function measureRenderedRows<Item extends Element>(
  list: Virtualizer<HTMLDivElement, Item>,
): void {
  const changed: [index: number, height: number][] = [];
  for (const [key, element] of list.elementsCache) {
    if (!element.isConnected) continue;
    const known = list.itemSizeCache.get(key);
    const height =
      known === undefined
        ? list.options.measureElement(element, undefined, list)
        : layoutHeight(element);
    if (height !== known) changed.push([list.indexFromElement(element), height]);
  }
  for (const [index, height] of changed) list.resizeItem(index, height);
}
