import { followsEnd } from "./live-end";

/**
 * Whether a row's change of size moves the scroll with it, in a list laid out from its end, where
 * offsets count from the end and the dock covers `endRoom` at the view's bottom, the room below
 * the newest row. The reader reads down to the dock's top edge, `offset + endRoom` from the end:
 * once the end room has left the view, every row that starts below that line, wholly below it or
 * spanning it, grows away from the end and moves every row the reader sees by its change unless
 * the scroll moves with it. Measured with the line at the view's bottom edge instead, a row whose
 * edge stood 0.28 px above that edge moved them 2 to 12.6 px a frame as it grew (pli_750bd8c7).
 *
 * While the end room is still in the view, the newest row's end stands in it, under the dock, and
 * the view moves with that row as it does at the live end, so each streamed line grows into view
 * and the reader's own small move returns them to the end. Held there, the newest reply moved a
 * reader 15 px above the end 37 px further away with each streamed line, and neither the margin
 * scenes' reader nor the drag scene's reader reached the end (CI at 00a01c4f4, pli_750bd8c7).
 */
export function movesWithRow(rowStart: number, offset: number, endRoom: number): boolean {
  return !followsEnd(offset) && offset >= endRoom && rowStart < offset + endRoom;
}
