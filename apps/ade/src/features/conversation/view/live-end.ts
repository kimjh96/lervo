/**
 * How far above its end the view still stands at its end, so a fractional rest at the end keeps
 * following, while a reader who scrolls a few pixels up stops following.
 */
export const END_PX = 4;

/**
 * How far above its end a scroller shows. A scroll past the end stands at the end, not above it, so
 * it counts 0 (pli_a0c2b645).
 */
export function distanceFromEnd(
  view: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">,
): number {
  return Math.max(0, view.scrollHeight - view.clientHeight - view.scrollTop);
}

/** Whether a view standing `distance` above its end stands at its end and follows it. */
export function followsEnd(distance: number): boolean {
  return distance <= END_PX;
}

/** Whether a scroller stands at its end. */
export function standsAtEnd(element: Parameters<typeof distanceFromEnd>[0]): boolean {
  return followsEnd(distanceFromEnd(element));
}
