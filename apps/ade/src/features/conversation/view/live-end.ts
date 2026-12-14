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
 * How many viewports of room a window that ends before the live end keeps below its last row, for
 * the later items it does not hold (pli_39f42f88). The list lays out from its end, and at its end,
 * where its scroll position is zero, the browser keeps no reader's place: it holds the end in view,
 * so a later page that landed while the reader rested at the end of such a window moved their rows
 * by all it added, 98 px to a page. With the room, that end is the live end alone. A later page loads
 * as many viewports before the window's last row, so a reader reaches the room's end only by
 * scrolling twice that distance while one page answers. The room also keeps the place of each later
 * page the window lets go, so that page lands into it again (`keptPlace`); a later page the window
 * never held, taller than the room, is taken back by one write, and the room stays.
 */
export const LATER_ROOM_VIEWPORTS = PREFETCH_VIEWPORTS;

/**
 * How far the view stands above the list's end. The list lays out from its end, where its scroll
 * position is zero, and scrolls up to negative positions.
 */
export function fromEnd(element: HTMLElement): number {
  return -element.scrollTop;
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

/**
 * Whether the view stands within reach of the list's end: as near as the next later page loads,
 * not counting the `room` a window that ends before the live end keeps below its last row. What
 * waits below the reader lands here, out of sight and away from the list's end, where the browser
 * keeps their place. Held until they reached the live end instead, everything the agent added
 * while they scrolled landed at the one place where the browser keeps no reader's place, and
 * moved the row they read by all it added, about 23,000 px after 76 replies (pli_39f42f88).
 */
export function withinReach(element: HTMLElement, room = 0): boolean {
  return fromEnd(element) - room < element.clientHeight * PREFETCH_VIEWPORTS;
}

/**
 * Whether the view stands within reach of the list's start, as near as the next earlier page
 * loads.
 */
export function withinReachOfStart(element: HTMLElement): boolean {
  return (
    element.scrollHeight - element.clientHeight - fromEnd(element) <
    element.clientHeight * PREFETCH_VIEWPORTS
  );
}
