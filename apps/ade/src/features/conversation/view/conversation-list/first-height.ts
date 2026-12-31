import { movesItsSpace } from "@lervo/ui";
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
 *
 * So does the first height of a row that opens its space, which starts at nothing where the reader
 * sees it (`opens` of the list). Counted from the room's lower edge, one that arrived just under the
 * view's top took its whole estimate off the reader's place (Orin, pli_8a1ba0cc).
 */
export function judgeHeight(list: List, element: Element): void {
  const key = list.options.getItemKey(list.indexFromElement(element));
  const ownRule = list.itemSizeCache.has(key) || movesItsSpace(element);
  list.shouldAdjustScrollPositionOnItemSizeChange = ownRule ? undefined : startsAboveReader;
}

/**
 * Tells the virtualizer the same before it takes the height of a mounted row that a commit changed.
 * What came over the row's words (`overWords`) opens upward where the row starts above the view, so
 * the words being read stay. By the virtualizer's own rule such a row grew at its end: a reader whose
 * first row in view took a speaker line went 34.6 px down (pli_21bb560d). Any other change keeps
 * that rule.
 */
export function judgeChange(list: List, overWords: boolean): void {
  list.shouldAdjustScrollPositionOnItemSizeChange = overWords ? startsAboveView : undefined;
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

function startsAboveView(row: VirtualItem, _: number, list: List): boolean {
  return row.start < (list.scrollOffset ?? 0);
}

function startsAboveReader(row: VirtualItem, _: number, list: List): boolean {
  return row.start < (list.scrollOffset ?? 0) + list.options.paddingStart;
}
