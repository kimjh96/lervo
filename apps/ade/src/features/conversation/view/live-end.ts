/**
 * How close to the bottom counts as the live end, so a bounce at the bottom stays there. The list
 * lays out from its end, where its scroll position is zero, and scrolls up to negative positions.
 */
export const LIVE_END_PX = 4;

/**
 * How many viewports from either edge the next page loads. A page that loaded only at the very
 * top landed while the wheel pressed against the top, and the view jumped as it took its place
 * (2026-11-28); loading ahead lets each page land out of sight.
 */
export const PREFETCH_VIEWPORTS = 1.5;

/**
 * How far the view stands above the list's end. The list lays out from its end, where its scroll
 * position is zero, and scrolls up to negative positions.
 */
export function fromEnd(element: HTMLElement): number {
  return -element.scrollTop;
}

/**
 * Whether the end of what the list shows is within the reach where the next page loads, so what
 * lands there lands out of sight before the reader reaches it.
 */
export function endWithinReach(element: HTMLElement): boolean {
  return fromEnd(element) < element.clientHeight * PREFETCH_VIEWPORTS;
}

/**
 * Whether the view stands at the conversation's live end: at the list's end, with no later item
 * still to load below it. A window that dropped its newest pages past its bound ends before the
 * live end, so a reader who scrolls down to the end of what it shows reads on as the later pages
 * land; taken as the live end, the list followed each page that landed down to the newest one
 * (pli_293eb314).
 */
export function atLiveEnd(element: HTMLElement, hasLater: boolean): boolean {
  return !hasLater && fromEnd(element) <= LIVE_END_PX;
}
