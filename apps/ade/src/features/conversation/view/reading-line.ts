import { followsEnd } from "./live-end";

/**
 * Whether a row's change of size moves the scroll with it, in a list laid out from its end, where
 * offsets count from the end and the dock covers `endRoom` at the view's bottom. The reader reads
 * down to the dock's top edge, `offset + endRoom` from the end: every row that starts below that
 * line, wholly below it or spanning it, grows away from the end and moves every row the reader sees
 * by its change unless the scroll moves with it. Measured with the line at the view's bottom edge
 * instead, a reply under the dock that grew 36.64 px moved the rows in view 36.6 px with no write,
 * and a row whose edge stood 0.28 px above that edge moved them 2 to 12.6 px a frame as it grew
 * (pli_750bd8c7). A view that follows the end moves with none: the newest row grows into view there.
 */
export function movesWithRow(rowStart: number, offset: number, endRoom: number): boolean {
  return !followsEnd(offset) && rowStart < offset + endRoom;
}
