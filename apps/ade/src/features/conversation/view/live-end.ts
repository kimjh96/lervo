/**
 * How far above its end the view still stands at its end, so a fractional rest at the end keeps
 * following, while a reader who scrolls a few pixels up stops following.
 */
export const END_PX = 4;

/**
 * Whether a view scrolled to `top` stands at a list's `end`, the farthest it scrolls, and follows
 * it. A scroll past the end stands at the end, not above it (pli_a0c2b645).
 */
export function standsAtEnd(top: number, end: number): boolean {
  return top >= end - END_PX;
}
