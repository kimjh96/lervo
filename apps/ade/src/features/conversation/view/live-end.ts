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
 * How far a reader's own move up takes the view above the list's end before it leaves the live end:
 * the scroll moves in whole pixels and the list's end in fractions, so a view at its end can stand a
 * fraction above it.
 */
const LEAVE_PX = 1;

/** What a scroll does to the view's following of the live end. */
export type FollowTurn = "leave" | "return" | "keep";

/**
 * What a scroll does to the view's following of the live end (ADE motion, "Following the stream").
 * Only the reader leaves it, by their own move up of however little, inside the live end's margin
 * too; reaching the live end otherwise returns to it, whatever moved the view there. Judged first by
 * where it landed, a reader's slow read up from the end as the reply grew, 4 px a frame, landed
 * within `LIVE_END_PX` each time and counted as the end, and the growth that followed wrote the view
 * back to it. With the write `useFollowEnd` made before the scroll was heard, it held a reader at the
 * end for 150 steps up (past-end scene, 2026-12-16; pli_570049f8).
 */
export function followTurn(
  element: HTMLElement,
  scroll: { readonly byUser: boolean; readonly movedUp: boolean; readonly hasLater: boolean },
): FollowTurn {
  if (scroll.byUser && scroll.movedUp && fromEnd(element) >= LEAVE_PX) return "leave";
  return atLiveEnd(element, scroll.hasLater) ? "return" : "keep";
}

/** What a commit does to a jump to the latest that has not moved the view yet. */
export type JumpTurn = "land" | "wait" | "drop";

/**
 * What a commit does to a jump to the latest that has not moved the view yet (ADE motion,
 * "Following the stream"). A reader who left the end since the jump drops it. It lands once the view
 * is live, and waits while a line the user opened or closed is held, since that line moves the view
 * itself once it settles. Decided only in the commit of the jump, a jump from a window that ends
 * before the live end wrote nothing when the newest page showed, and the view stayed 10,437 px above
 * the end (headless check, 2026-12-16; Bora on pli_3ad6d6d7).
 */
export function jumpTurn(view: {
  readonly following: boolean;
  readonly live: boolean;
  readonly holding: boolean;
}): JumpTurn {
  if (!view.following) return "drop";
  return view.live && !view.holding ? "land" : "wait";
}

/**
 * Where the view knows its scroller to stand: at its own write whose scroll is not heard yet, else
 * at the last scroll heard.
 */
export interface KnownScroll {
  readonly heard: number;
  readonly own: number | null;
}

/**
 * What a scroll heard at `top` says about the reader, judged from where the view knows the scroller
 * to stand (`KnownScroll`). Judged from the last scroll heard alone, a reader's move up 2 px that
 * landed before the view's write to the end was heard counted as a move down from where they stood
 * before that write, inside the live end, and the reader was held there (live-end scene, a move up
 * before the view's write is heard; Bora on pli_4daf09fb, 2026-12-16).
 */
export function heardScroll(
  known: KnownScroll,
  top: number,
  recentInput: boolean,
): { readonly byUser: boolean; readonly movedUp: boolean } {
  const own = known.own !== null && Math.abs(top - known.own) < 1;
  return { byUser: !own && recentInput, movedUp: top < (known.own ?? known.heard) };
}

/**
 * Whether the scroller stands away from where the view knows it to stand, moved by a scroll not
 * heard yet. Judged from the last scroll heard alone, the view's own write not heard yet counted as
 * a reader's move, and the next growth in that frame was not followed (Bora on pli_4daf09fb).
 */
export function movedUnheard(known: KnownScroll, top: number): boolean {
  return Math.abs(top - (known.own ?? known.heard)) >= 1;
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
