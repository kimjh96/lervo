/**
 * How far above its end the view still stands at its end, so a fractional rest at the end keeps
 * following, while a reader who scrolls a few pixels up stops following.
 */
const END_PX = 4;

/**
 * How far above its end a scroller laid out from its end (`column-reverse`) shows, from its
 * `scrollTop`: 0 at the end and negative above it. A bounce past the end makes `scrollTop` positive
 * for a moment; that view stands at the end, not above it, so it counts 0 (pli_a0c2b645).
 */
export function distanceFromEnd(scrollTop: number): number {
  return Math.max(0, -scrollTop);
}

/** Whether a view standing `distance` above its end stands at its end and follows it. */
export function followsEnd(distance: number): boolean {
  return distance <= END_PX;
}

/** Whether a scroller laid out from its end (`column-reverse`) stands at its end. */
export function standsAtEnd(element: Pick<HTMLElement, "scrollTop">): boolean {
  return followsEnd(distanceFromEnd(element.scrollTop));
}
