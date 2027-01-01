/** Half of the smallest part of a pixel the browser lays out in, so a sum's own error adds none. */
const SUM_ERROR_PX = 1 / 128;

/**
 * How far down the list lies so that it ends on a whole pixel. A scroll rests on whole pixels, and a
 * row can be parts of one tall: as the rows above a conversation just opened landed, each changed
 * the part the list's length ended on, so the newest message went up or down by it beside the status
 * line, which holds still (pli_a8ec26c3).
 *
 * At the live end it follows the length, so the end stays where it is on screen. Away from it, it
 * stays as it was: a reader there keeps the row they read, whatever grows under it.
 */
export function endRest(): (length: number, live: boolean) => number {
  let rest = 0;
  return (length, live) => {
    if (live) rest = Math.max(0, Math.ceil(length - SUM_ERROR_PX) - length);
    return rest;
  };
}
