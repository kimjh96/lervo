import { type RefObject, useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";

import { roomUnheld } from "./end-room";
import { useLandedWindow } from "./landed-window";
import { hearList } from "./list-heard";
import { belowOf } from "./room-layout";

/**
 * What the view does with the reader's place: it follows the live end, a line the reader opened or
 * closed keeps its own edge while it moves, or the view keeps the row the reader reads.
 */
export type PlaceMode = "live" | "toggling" | "reading";

/**
 * How the view keeps the reader's row: the room under the rows takes the change back, the room
 * returns to the place of the pages the window let go, or one scroll write takes back the move.
 */
type KeptStep = "absorb" | "return" | "write";

interface Kept {
  readonly step: KeptStep;
  readonly room: number;
  /** The scroll position the view writes, or null when it writes none. */
  readonly to: number | null;
}

/**
 * The scroll the reader or the view last chose, the scroll now, and the top of the scroll's range
 * in the list's current layout. All are negative above the list's end.
 */
interface Scrolls {
  readonly chosen: number;
  readonly now: number;
  readonly top: number;
}

/**
 * How the view keeps the reader's row once a change below it moved the row by `moved` px in the
 * list's layout, down for a positive move. While the reader scrolls, the room under the rows takes
 * back every move the list can show, and the view writes no scroll. The list shows a room below
 * zero in the rows it does not mount below the reader's row, at its end and between the rows it
 * renders (`roomLayout`), so the room goes below zero as far as those rows reach (`below`): a row
 * that grew below a reader whose room was spent takes its growth from them, and the padding stays
 * at zero or more. With the room only at zero or more,
 * a window that holds the live end, whose room is zero at rest, wrote each such growth over the
 * reader's moving scroll, 68 px in the real window (2026-12-15; Bora on #1687). The padding cannot
 * go below zero: the list's end is its scroll origin, and rows pushed past it are overflow the
 * reader cannot reach (CSS Overflow 3; headless WebKit probe, 2026-12-15). So once the rows below
 * are mounted, as near the list's end, the room is what the list shows (`shownRoom`), and a move
 * larger than it is taken back by one write, the room staying as it was: a write that spent the
 * room as well left none for the rows that mounted after the page, and each of them wrote again in
 * the reader's next steps (31.5 px in the layout check).
 *
 * A window that holds the live end keeps no room at rest (`base` zero). The room the last page
 * left, as a row below the reader shrank, or took below zero, as one grew, stays while the reader
 * scrolls, and returns at their next rest with one write while nothing scrolls. Returned once their scroll brought it within a view, it
 * was written over their moving scroll (pli_570049f8); kept, it shows as blank below the rows until
 * they rest (1,178 px in the layout check, 2026-12-15), which is the cost of writing nothing under
 * their hand.
 *
 * Under a window that ends before the live end, `base` is the place of the later items the window
 * let go (`letGoOnRender`), and the room keeps every pixel above `base` it took, at rest as well.
 * A later page the window lets go below a reader who reads back moves their row down by the
 * page's height, and the room takes that height; the page lands again as they read down, into the
 * room it left. A room returned to `base` at rest gave that place away, and each later page landed
 * below the reader while they scrolled with nothing to take it: 11,797 px written over their scroll
 * at every page in the layout check, which passed only while the write came after their input
 * rested (CI, 2026-12-14; pli_39f42f88). So at rest, and when the browser pulled the scroll, the
 * room takes every move that leaves it at `base` or more; only what would take it below `base`
 * returns the room to `base`, and one write takes back the move.
 *
 * A list that shrank past the chosen scroll makes the browser pull the scroll into its new range,
 * which already moved the reader's row. The view then keeps the row at once, even while the reader
 * scrolls, and counts the write from the chosen scroll: a write counted from the pulled scroll
 * moved the row by all the list lost (22,666 px; pli_39f42f88). The room takes the move in that
 * same write when it can, so the write puts the scroll back where the reader chose; otherwise the
 * room returns to `base` in that write, which counts the move the return makes: returned first,
 * with the write left to the next keep, the next commit read the pulled scroll as the one the
 * reader chose, and the write fell short by the pull, 442 px in the real window (2026-12-15;
 * pli_39f42f88).
 *
 * The scroll moves in whole pixels and the layout in fractions of one, so the room keeps the part
 * of the move under a pixel that the write cannot take: a rest that wrote only the rounded move
 * left the row 0.16 px off (pli_39f42f88). A room within a pixel of the let-go place is that part.
 * The write takes the nearest whole scroll whose part left over keeps the room at its floor or
 * more: a room below what the padding shows has no height to show, so the list kept the room it
 * showed, and each rest chased
 * a move it predicted and never made, writing back and forth between two pixels until the page
 * stopped (2026-12-14; pli_39f42f88).
 */
export function keptPlace(input: {
  readonly room: number;
  /** The room the window keeps at rest, the place of the later items it let go. */
  readonly base: number;
  /** The height of the rows not mounted below the row the view keeps (`roomLayout`). */
  readonly below: number;
  readonly moved: number;
  readonly resting: boolean;
  readonly scroll: Scrolls;
}): Kept {
  const { base, below, moved, scroll } = input;
  const room = shownRoom(input.room, below);
  const pulled = scroll.chosen < scroll.top;
  const next = room + moved;
  if (!input.resting && !pulled) {
    // While the reader scrolls, the room takes every move the padding can show, and keeps what it
    // took until they rest. Only a move larger than that is written.
    if (next >= -below) return { step: "absorb", room: next, to: null };
    return written(scroll.now + moved, room, scroll.now);
  }
  // The room holds the place of the later items the window let go.
  const holds = base > 0;
  if (holds && next >= base) {
    if (!pulled) return { step: "absorb", room: next, to: null };
    return written(scroll.chosen, next, scroll.now);
  }
  // The room off the let-go place. At rest, a part under a pixel is what one write folds in.
  const off = room - base;
  if (pulled) return written(scroll.chosen + moved + off, base, scroll.now);
  if (Math.abs(off) >= 1) return { step: "return", room: base, to: null };
  if (moved + off === 0) return { step: "write", room, to: null };
  return written(scroll.now + moved + off, base, scroll.now);
}

/**
 * The room the list shows over `below` px of rows it does not mount below the reader's row: a room
 * lower than those rows reach shows as theirs (`roomLayout`). A range that mounted those rows while
 * the room was below zero moved the reader's row by the part the list could not show, which the
 * next keep measures.
 */
const shownRoom = (room: number, below: number) => Math.max(room, -below);

/**
 * The write to the exact scroll `exact` that keeps the row, with the room at `floor` plus the part
 * under a pixel the whole-pixel scroll cannot take, never below `floor`.
 */
function written(exact: number, floor: number, now: number): Kept {
  const nearest = Math.round(exact);
  const to = floor + exact - nearest >= 0 ? nearest : Math.floor(exact);
  return { step: "write", room: floor + exact - to, to: to === now ? null : to };
}

/** The row the reader reads, its place in the list's layout, which no scroll moves, and its height. */
interface Held {
  readonly row: Element;
  readonly at: number;
  readonly height: number;
}

/**
 * The row in the view whose top stands nearest the view's middle, where the reader reads. The
 * list lays out from its end, so a row that grows pushes only the rows above it; keeping the held
 * row's top takes that growth back from the room and moves the rows below it instead. Held at the
 * view's top, a row there that grew by 2.2 px moved every row the reader read below it (real window,
 * page keys, 2026-12-15; pli_570049f8). Held at the middle, a change on either side moves only the
 * rows beyond it, away from where the reader reads.
 */
function heldRow(element: HTMLElement): Held | null {
  const view = element.getBoundingClientRect();
  const middle = (view.top + view.bottom) / 2;
  let held: Held | null = null;
  let nearest = Infinity;
  for (const row of element.querySelectorAll(":scope > * > [data-index]")) {
    const box = row.getBoundingClientRect();
    if (box.bottom <= view.top) continue;
    if (box.top >= view.bottom) break;
    const off = Math.abs(box.top - middle);
    if (off >= nearest) continue;
    nearest = off;
    held = { row, at: box.top - view.top + element.scrollTop, height: box.height };
  }
  return held;
}

/** Where `row` stands in the list's layout: its top in the view plus the view's scroll. */
const placeOf = (row: Element, element: HTMLElement) =>
  row.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;

/** Whether the reader's own scroll took the held row out of the view, read with no layout. */
const scrolledOut = (held: Held, element: HTMLElement) => {
  const top = held.at - element.scrollTop;
  return top + held.height <= 0 || top >= element.clientHeight;
};

/** Writes the view's own scroll, whose scroll event the user's scroll ignores; returns where it is. */
function scrollTo(
  element: HTMLElement,
  to: number,
  selfScrolled: RefObject<number | null>,
): number {
  element.scrollTop = to;
  selfScrolled.current = element.scrollTop;
  return element.scrollTop;
}

/**
 * Keeps the row the reader reads where it is when anything below it changes: a page that lands or
 * drops, a row that mounts at its own height, or a reply that streams (ADE motion, "Following the
 * stream"). Returns the room the list keeps under its rows.
 *
 * The list lays out from its end, so the browser keeps the reader's place for every change above
 * the view, but nothing keeps it for a change below: the WebKit the app runs on has no scroll
 * anchoring (`CSS.supports("overflow-anchor", "auto")` is false in the installed app), and a later
 * page that landed below a reader moved their row by 11,797 px (pli_39f42f88). So the view keeps
 * the row itself, in the layout that changed it, before the frame paints: after each commit of the
 * list, and when a row changes its own height. It holds the row whose top stands nearest the view's
 * middle (`heldRow`) and that row's place in the list's layout, which the reader's own scroll does
 * not move.
 *
 * While the reader scrolls, the platform owns the scroll position on its own thread, and a write
 * landed a frame late or over their next step (pli_40fa7ee0): the room under the rows takes the
 * change back instead. Under a window that ends before the live end, the room keeps the place of
 * the later pages the window let go, so each lands again into it as the reader reads down. The room
 * holds only heights the list knows, so a page it cannot take whole, as one the window never held,
 * or one whose place a growing row took, waits for their rest (`landsWhole`): the list shows the
 * window it showed until then, whole, since its rows read more of it than its items. Held as items
 * alone, the rows counted from the held end while the view drew the new window's items, and the
 * turn's line and the end row it drew changed below the reader: 185.8 px under their scroll, and
 * the room left by it was written back over their next step, 300 px (layout check under load,
 * 2026-12-15; pli_39f42f88). Once their scroll rests, a room spent below the place returns to it, the
 * page lands, and one write takes back the row's move. Under a window that holds the live end, a
 * room left, or spent below zero into the rows not mounted below, stays while the reader scrolls
 * and returns, with one write, once they rest.
 *
 * A later page the window lets go or that lands changes the room by its items' heights in the same
 * render, before the list commits it (`roomOnRender`), so the rows the list still shows keep their
 * places whatever rows are mounted; what the view measures after that commit is only what the
 * list's heights did not know.
 *
 * At the live end the view follows the end, and the room is gone. While a toggled line moves, the
 * room stays as it is, and the row is chosen again once the line rests.
 */
export function useKeptPlace<
  W extends { readonly items: readonly { readonly itemId: string }[]; readonly hasLater: boolean },
>(input: {
  scroller: RefObject<HTMLDivElement | null>;
  /** The position the view last scrolled to itself, whose scroll event is not the user's. */
  selfScrolled: RefObject<number | null>;
  mode: PlaceMode;
  /**
   * The window the list is to show: its items, oldest first, and whether it ends before the live
   * end, so the room keeps the place of what it let go.
   */
  window: W;
  /** The height the list lays an item out at: its measured height, else its estimate. */
  sizeOf: (item: W["items"][number]) => number;
  /**
   * Brings the list's model the height each rendered row has now and the scroll the view keeps
   * (`scrollTop`), so the commit of the room chooses its rows from the layout and that scroll.
   */
  hear: (scrollTop: number) => void;
}): {
  /** The window the list shows: the one given, once the room takes its change below the reader. */
  window: W;
  /** The room the list keeps under its rows. */
  room: number;
  /** Reads the scroll the reader chose, before a commit of the list changes the page. */
  before: () => void;
  /** Whether the window given waits for the reader's rest to land (`loadsLater`). */
  waits: boolean;
} {
  const { scroller, selfScrolled } = input;
  const { shown, room, setRoom, kept, setScrolling } = useLandedWindow(
    input.window,
    input.mode === "live",
    input.sizeOf,
  );
  const held = useRef<Held | null>(null);
  // The scroll the reader or the view last chose, as its scroll event or the view's write said.
  // The browser's pull into a shrunk list fires its scroll event only after the keep.
  const chosen = useRef(0);
  const resting = useRef<() => boolean>(() => true);
  // A write decided with a room the list does not show yet waits for the commit that shows it.
  // Written first, it reached past the list's top under the old room, and the browser cut it there:
  // the row stood 442 px off, and the next commit read the cut scroll as the reader's own
  // (2026-12-15, real window; pli_39f42f88). The list's model hears the waiting write before that
  // commit, so the commit chooses its rows from it: heard only after the write, inside the
  // observer's delivery, the model chose its rows again, the list changed its size once more in
  // that delivery, and the browser reported a ResizeObserver loop at each such write (layout check
  // under a runner's load, 14 in one run; 2026-12-15).
  const waiting = useRef<number | null>(null);
  // `outside` says the list changed with no commit of its own, so the room commits at once.
  const keep = useEffectEvent((outside: boolean) => {
    const element = scroller.current;
    if (element === null) return;
    if (waiting.current !== null) {
      chosen.current = scrollTo(element, waiting.current, selfScrolled);
      waiting.current = null;
    }
    // The list's model hears a row that changed on its own only from its own observer, after this
    // one, and the view's scroll write only from its scroll event, after the commit. A commit of
    // the room chose its rows from the old heights and scroll under the new room: the top row it
    // rendered left the range, mounted again in the next delivery, and the browser reported the
    // row it still watched as a ResizeObserver loop (2026-12-14; pli_39f42f88).
    const apply = (next: number, wrote: boolean) => {
      if (next === room && !wrote) return;
      input.hear(waiting.current ?? element.scrollTop);
      if (next === room) return;
      if (outside) flushSync(() => setRoom(next));
      else setRoom(next);
    };
    if (input.mode !== "reading") {
      held.current = null;
      if (input.mode === "live") apply(0, false);
      return;
    }
    const was = held.current;
    if (was === null || !was.row.isConnected) {
      held.current = heldRow(element);
      // With no row held, nothing measures a move (`roomUnheld`).
      apply(roomUnheld({ room, base: kept, resting: resting.current() }), false);
      return;
    }
    const at = placeOf(was.row, element);
    // The list marks the height of the rows it does not mount below each row (`roomLayout`).
    const below = belowOf(was.row);
    const place = keptPlace({
      room,
      base: kept,
      below,
      moved: at - was.at,
      resting: resting.current(),
      scroll: {
        chosen: chosen.current,
        now: element.scrollTop,
        top: element.clientHeight - element.scrollHeight,
      },
    });
    if (place.to !== null && place.room !== room) waiting.current = place.to;
    else if (place.to !== null) chosen.current = scrollTo(element, place.to, selfScrolled);
    // The room's return moves the row, and the next keep writes that move with the rest.
    // Otherwise the row is held where it stands once the room took back what it could.
    if (place.step !== "return")
      held.current = { ...was, at: at + shownRoom(room, below) - place.room };
    apply(place.room, place.to !== null);
  });
  useLayoutEffect(() => keep(false));
  useEffect(() => {
    const element = scroller.current;
    const list = element?.firstElementChild;
    if (element === null || list === null || list === undefined) return;
    const heard = hearList(element, list, {
      input: () => setScrolling(true),
      changed: () => keep(true),
      rested: () => {
        setScrolling(false);
        keep(true);
      },
      // The reader's own scroll takes the held row out of view; the row in view is held then,
      // before anything below it changes.
      scrolled: () => {
        chosen.current = element.scrollTop;
        const was = held.current;
        if (was !== null && scrolledOut(was, element)) held.current = heldRow(element);
      },
    });
    resting.current = () => !heard.recent();
    chosen.current = element.scrollTop;
    return heard.stop;
  }, [scroller, setScrolling]);
  // A page that lands while the reader scrolls can commit before the scroll event that says where
  // their scroll went, and a list that shrank in that commit pulls the scroll before the view reads
  // it: counted from the scroll before their last step, the write undid that step, 60 px in the
  // real window (pli_39f42f88). Before the commit, the page still shows the scroll they chose.
  const before = () => {
    const element = scroller.current;
    if (element !== null) chosen.current = element.scrollTop;
  };
  return { window: shown, room, before, waits: shown !== input.window };
}
