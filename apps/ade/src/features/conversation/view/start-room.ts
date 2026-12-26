import { sizes } from "@lervo/design-tokens";

/**
 * The place of the earlier page's failure line while it says one line: the room above it, the line,
 * and the room between messages under it (`.earlier` and `.earlierLine`). In whole pixels, as the
 * line's own height is measured, so a line that comes into its place moves no row.
 */
const LINE_PLACE_PX = Math.round(sizes.space["24"] + sizes.line.meta + sizes.space["20"]);

/**
 * The room the list keeps above its first row, where the earlier page's failure line stands
 * `failureHeight` tall.
 *
 * While the conversation goes on before that row, the line's place stays open, empty until a read
 * fails. The list keeps the row being read in place, so a place that opened only when the read
 * failed opened above a reader resting at that end, and they never saw the line (44 px above the
 * view in the real window; pli_f95bf0dc).
 *
 * The place closes with the conversation's first row in the list, in the render that lands it. The
 * last page can be read and still wait to land, and a place that closed as it was read pulled the
 * rows of a reader at the top up by its 62 px (pli_efba0c62). One read back from the page closed a
 * commit after the landing, and pulled them up the same (pli_3c036421).
 */
export function startRoomOf(startsConversation: boolean, failureHeight: number): number {
  return startsConversation ? failureHeight : Math.max(failureHeight, LINE_PLACE_PX);
}
