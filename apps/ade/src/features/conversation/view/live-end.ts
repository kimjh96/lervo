import { pastEndOf } from "./room-layout";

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
 * position is zero, and scrolls up to negative positions. A list that draws its rows past its end
 * (`roomLayout`) ends that much lower, where the scroll reaches past zero.
 */
export function fromEnd(element: HTMLElement): number {
  return endScroll(element) - element.scrollTop;
}

/**
 * The scroll at which the view stands at the list's end: zero, or past it by as far as the list
 * draws its rows past its end (`roomLayout`). A move to the end that wrote zero there left the view
 * that far above the end, which `fromEnd` read as a reader who had scrolled up (Bora on
 * pli_95ae9d47).
 */
export function endScroll(element: HTMLElement): number {
  return pastEndOf(element.firstElementChild);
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
 * Whether the next later page is to load: the view stands within reach of the window's last row
 * (`withinReach`), and no window given waits for the reader's rest to land. Asked for by the end of
 * the window shown while one waited, each step at that end loaded one more page, and 272 items
 * whose heights nobody knew landed at one rest; the reader's row unmounted under the writes that
 * followed (layout check under load, 2026-12-15; pli_39f42f88).
 */
export function loadsLater(element: HTMLElement, page: { room: number; waits: boolean }): boolean {
  return !page.waits && withinReach(element, page.room);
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
