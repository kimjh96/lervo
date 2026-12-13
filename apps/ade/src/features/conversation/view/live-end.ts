/**
 * How close to the bottom counts as the live end, so a bounce at the bottom stays there. The list
 * lays out from its end, where its scroll position is zero, and scrolls up to negative positions.
 */
export const LIVE_END_PX = 4;

/**
 * Whether the view stands at the conversation's live end: at the list's end, with no later item
 * still to load below it. A window that dropped its newest pages past its bound ends before the
 * live end, so a reader who scrolls down to the end of what it shows reads on as the later pages
 * land; taken as the live end, the list followed each page that landed down to the newest one
 * (pli_293eb314).
 */
export function atLiveEnd(element: HTMLElement, hasLater: boolean): boolean {
  return !hasLater && -element.scrollTop <= LIVE_END_PX;
}
