/**
 * How far above its end the view still stands at its end, so a fractional rest at the end keeps
 * following, while a reader who scrolls a few pixels up stops following.
 */
const END_PX = 4;

/** Where a scroller stands and how much it holds, as its element reports them. */
export type ScrollPlace = Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">;

/**
 * How far above its end a scroller laid out from its top shows: 0 at the end. A bounce past the end
 * makes `scrollTop` larger than the end for a moment; that view stands at the end, not above it, so
 * it counts 0 (pli_a0c2b645).
 */
export function distanceFromEnd(place: ScrollPlace): number {
  return Math.max(0, place.scrollHeight - place.clientHeight - place.scrollTop);
}

/** Whether a view standing `distance` above its end stands at its end and follows it. */
export function followsEnd(distance: number): boolean {
  return distance <= END_PX;
}

/** Whether a scroller stands at its end. */
export function standsAtEnd(place: ScrollPlace): boolean {
  return followsEnd(distanceFromEnd(place));
}
