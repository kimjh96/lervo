/**
 * How far above its end the view still stands at its end, so a bounce or a fractional rest at the
 * end keeps following, while a reader who scrolls a few pixels up stops following.
 */
const END_PX = 4;

/** Whether a scroller laid out from its end (`column-reverse`) stands at its end. */
export function standsAtEnd(element: HTMLElement): boolean {
  return Math.abs(element.scrollTop) <= END_PX;
}
