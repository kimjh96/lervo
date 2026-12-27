import type { VirtualItem, Virtualizer } from "@tanstack/react-virtual";

type List = Virtualizer<HTMLDivElement, Element>;

/**
 * Tells the virtualizer, before it takes a row's height, whether that height moves the reader's
 * place. Its own rule for a row's first height is that the row starts above the view's top. A
 * reader who waits at the very top for the earlier page has the start room there (`paddingStart`),
 * and the first row under it. The page then lands above that row, and its last row, when shorter
 * than the room, starts inside the view: its estimate's error went uncorrected, and the rows being
 * read went back up by it (pli_67f729ff).
 *
 * So a row's first height counts from the start room's lower edge, where the reader's rows begin.
 * The virtualizer still makes the correction, and any later height keeps its own rule.
 */
export function judgeHeight(list: List, element: Element): void {
  const key = list.options.getItemKey(list.indexFromElement(element));
  list.shouldAdjustScrollPositionOnItemSizeChange = list.itemSizeCache.has(key)
    ? undefined
    : startsAboveReader;
}

/**
 * Whether `height` is not the one the list lays the row out with. The virtualizer passes a height on
 * only then, so a row that mounts at the height it was given room for changes nothing.
 */
export function isNewHeight(list: List, element: Element, height: number): boolean {
  const index = list.indexFromElement(element);
  const key = list.options.getItemKey(index);
  return (list.itemSizeCache.get(key) ?? list.measurementsCache[index]?.size) !== height;
}

function startsAboveReader(row: VirtualItem, _: number, list: List): boolean {
  return row.start < (list.scrollOffset ?? 0) + list.options.paddingStart;
}
