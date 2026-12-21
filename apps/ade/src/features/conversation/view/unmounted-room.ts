/**
 * The room the rows not mounted take above and under the mounted ones, as the rows' padding. The
 * virtual list counts the room under the newest row (`paddingStart`) and above the first
 * (`paddingEnd`) in its offsets, while those rooms are boxes in the flow; the padding is the sum of
 * the rows not mounted, with the rooms taken out as the list counted them. The layout then stands
 * on the boxes alone, so a room the list learns a frame after its box changed moves no row on
 * screen (pli_ba4e80e1).
 */
export function unmountedRoom(list: {
  /** The list's whole length, both rooms counted. */
  total: number;
  paddingStart: number;
  paddingEnd: number;
  /** Where the newest mounted row starts and the earliest ends; none when no row mounts. */
  newest: number | undefined;
  earliest: number | undefined;
}): { paddingBlockStart: number; paddingBlockEnd: number } {
  return {
    paddingBlockStart: list.total - list.paddingEnd - (list.earliest ?? list.paddingStart),
    paddingBlockEnd: (list.newest ?? list.paddingStart) - list.paddingStart,
  };
}
