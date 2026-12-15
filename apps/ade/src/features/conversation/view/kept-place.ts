import { motion } from "@lervo/design-tokens";
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { letGoOnRender, roomAtRest, roomOnRender, roomUnheld } from "./end-room";
import { readerInput } from "./reader-input";

/**
 * What the view does with the reader's place: it follows the live end, a line the reader opened or
 * closed keeps its own edge while it moves, or the view keeps the row the reader reads.
 */
export type PlaceMode = "live" | "toggling" | "reading";

/**
 * How the view keeps the reader's row: the room under the rows takes the change back, the room
 * returns to the window's room, or one scroll write takes back the move.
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
 * the change back, and the view writes no scroll. A change the room cannot take whole is taken back
 * by one write, and the room stays as it was: a write that spent the room as well left none for the
 * rows that mounted after the page, and each of them wrote again in the reader's next steps (31.5 px
 * in the layout check).
 *
 * A window that holds the live end keeps no room at rest (`base` zero), yet the rows between the
 * reader and that end still mount and measure as the reader scrolls toward them: the later page
 * that brings the window there lands at estimated heights. So a room left under such a window
 * stays, and takes those changes back like any room, as long as it lies more than one view below
 * the reader's view (`near` false). Returned as soon as the window reached the live end, it left
 * nothing to take them, and a row below a reader 13,000 px above the end wrote 32 px over their
 * scroll (layout check, 2026-12-15; pli_39f42f88). Once it comes within a view, it returns at once,
 * even while the reader scrolls, and one write takes back the row's move: kept until they rested,
 * it left 1,178 px with no row in a view the reader scrolled into (layout check, 2026-12-15).
 *
 * Under a window that ends before the live end (`base` above zero), `base` is the place of the
 * later items the window let go plus the window's own room for rows that grow below the reader
 * (`letGoOnRender`), and the room keeps every pixel above `base` it took, at rest as well. A later page the window lets go below a reader who reads back moves their row down by the
 * page's height, and the room takes that height; the page lands again as they read down, into the
 * room it left. A room returned to `base` at rest gave that place away, and each later page landed
 * below the reader while they scrolled with nothing to take it: 11,797 px written over their scroll
 * at every page in the layout check, which passed only while the write came after their input
 * rested (CI, 2026-12-14; pli_39f42f88). So at rest, and when the browser pulled the scroll, the
 * room takes every move that leaves it at `base` or more; only what would take it below `base`
 * returns the room to `base`, and one write takes back the move. A later page the window never
 * held, taller than the room, is still taken back by one write while the reader scrolls.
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
 * left the row 0.16 px off (pli_39f42f88). A room within a pixel of the window's room is that part.
 * The write takes the nearest whole scroll whose part left over keeps the room at zero or more: a
 * room below zero has no height to show, so the list kept the room it showed, and each rest chased
 * a move it predicted and never made, writing back and forth between two pixels until the page
 * stopped (2026-12-14; pli_39f42f88).
 */
export function keptPlace(input: {
  readonly room: number;
  /** The room the window keeps at rest; zero under a window that holds the live end. */
  readonly base: number;
  readonly moved: number;
  readonly resting: boolean;
  /** Whether the room under the rows lies within one view below the reader's view. */
  readonly near: boolean;
  readonly scroll: Scrolls;
}): Kept {
  const { room, base, moved, scroll } = input;
  const pulled = scroll.chosen < scroll.top;
  const next = room + moved;
  // The room holds a place below the rows: the later items the window does not hold, or the rows
  // still to measure below a reader the room cannot reach in one view. A room the window keeps no
  // more holds only what it still has: returned, it holds nothing, so its return's own move is
  // written, not taken back into it to return once more, without end.
  const holds = base > 0 || (room >= 1 && !input.near);
  if (!input.resting && !pulled) {
    // A room the window keeps no more, within a view of the reader, would show as blank below the
    // rows: it returns, and the next keep writes.
    if (!holds && room >= 1) return { step: "return", room: base, to: null };
    if (next >= 0 && (holds || next <= room)) return { step: "absorb", room: next, to: null };
    return written(scroll.now + moved, room, scroll.now);
  }
  if (holds && next >= base) {
    if (!pulled) return { step: "absorb", room: next, to: null };
    return written(scroll.chosen, next, scroll.now);
  }
  // The room off the window's room. At rest, a part under a pixel is what one write folds in.
  const off = room - base;
  if (pulled) return written(scroll.chosen + moved + off, base, scroll.now);
  if (Math.abs(off) >= 1) return { step: "return", room: base, to: null };
  if (moved + off === 0) return { step: "write", room, to: null };
  return written(scroll.now + moved + off, base, scroll.now);
}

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

/** The first row whose top stands in the view, else the first row reaching into it. */
function heldRow(element: HTMLElement): Held | null {
  const view = element.getBoundingClientRect();
  let reaching: Held | null = null;
  for (const row of element.querySelectorAll(":scope > * > [data-index]")) {
    const box = row.getBoundingClientRect();
    if (box.bottom <= view.top) continue;
    if (box.top >= view.bottom) break;
    const held = { row, at: box.top - view.top + element.scrollTop, height: box.height };
    if (box.top >= view.top) return held;
    reaching ??= held;
  }
  return reaching;
}

/** Where `row` stands in the list's layout: its top in the view plus the view's scroll. */
const placeOf = (row: Element, element: HTMLElement) =>
  row.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;

/** Whether the room under the rows lies within one view below the reader's view, read with no layout. */
const roomNear = (element: HTMLElement, room: number) =>
  -element.scrollTop - room < element.clientHeight;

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
 * list, and when a row changes its own height. It holds the first row whose top stands in the view
 * and that row's place in the list's layout, which the reader's own scroll does not move.
 *
 * While the reader scrolls, the platform owns the scroll position on its own thread, and a write
 * landed a frame late or over their next step (pli_40fa7ee0): the room under the rows takes the
 * change back instead. Under a window that ends before the live end, the room keeps the place of
 * the later pages the window let go, so each lands again into it as the reader reads down, and the
 * window's own room (`base`) besides, for the rows below the reader that grow while they scroll.
 * Once their scroll rests, a room spent below the two returns to them, and one write takes back
 * the row's move. A change larger than the room, such as a later page the window
 * never held, is taken back by one write while they scroll, and the room stays for the changes
 * after it. Under a window that holds the live end, the room stays while it lies more than one view
 * below the reader, and returns, with one write, as their scroll brings it within a view.
 *
 * A later page the window lets go or that lands changes the room by its items' heights in the same
 * render, before the list commits it (`roomOnRender`), so the rows the list still shows keep their
 * places whatever rows are mounted; what the view measures after that commit is only what the
 * list's heights did not know.
 *
 * At the live end the view follows the end, and the room is gone. While a toggled line moves, the
 * room stays as it is, and the row is chosen again once the line rests.
 */
export function useKeptPlace<T extends { readonly itemId: string }>(input: {
  scroller: RefObject<HTMLDivElement | null>;
  /** The position the view last scrolled to itself, whose scroll event is not the user's. */
  selfScrolled: RefObject<number | null>;
  mode: PlaceMode;
  /** The room the window keeps under its rows at rest, besides the place of the later items it let go. */
  base: number;
  /** The items the list shows, oldest first. */
  items: readonly T[];
  /** The height the list lays an item out at: its measured height, else its estimate. */
  sizeOf: (item: T) => number;
  /**
   * Brings the list's model the height each rendered row has now and the scroll the view keeps
   * (`scrollTop`), so the commit of the room chooses its rows from the layout and that scroll.
   */
  hear: (scrollTop: number) => void;
}): {
  /** The room the list keeps under its rows. */
  room: number;
  /** Reads the scroll the reader chose, before a commit of the list changes the page. */
  before: () => void;
} {
  const { scroller, selfScrolled } = input;
  const [room, setRoom] = useState(input.base);
  // The items the list showed at its last render: a change at their newest end changes the room
  // in this render, so the commit that shows it moves no row.
  const [shown, setShown] = useState(input.items);
  // The place of the later items the window let go, counted apart from the room (`letGoOnRender`).
  const [letGo, setLetGo] = useState(0);
  if (shown !== input.items) {
    setShown(input.items);
    const change = { was: shown, now: input.items, sizeOf: input.sizeOf };
    const following = input.mode === "live";
    const next = roomOnRender({ room, ...change, following });
    if (next !== room) setRoom(next);
    const place = input.base > 0 ? letGoOnRender({ place: letGo, ...change, following }) : 0;
    if (place !== letGo) setLetGo(place);
  }
  const kept = roomAtRest({ base: input.base, letGo });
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
    const near = roomNear(element, room);
    if (was === null || !was.row.isConnected) {
      held.current = heldRow(element);
      // With no row held, nothing measures a move (`roomUnheld`).
      apply(roomUnheld({ room, base: kept, resting: resting.current(), near }), false);
      return;
    }
    const at = placeOf(was.row, element);
    const place = keptPlace({
      room,
      base: kept,
      moved: at - was.at,
      resting: resting.current(),
      near,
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
    if (place.step !== "return") held.current = { ...was, at: at + room - place.room };
    apply(place.room, place.to !== null);
  });
  useLayoutEffect(() => keep(false));
  // A room the window keeps no more returns as the reader's scroll brings it within a view, before
  // it shows as blank below the rows.
  const approached = useEffectEvent(() => {
    const element = scroller.current;
    if (element === null || input.mode !== "reading" || kept > 0 || room < 1) return;
    if (roomNear(element, room)) keep(true);
  });
  useEffect(() => {
    const element = scroller.current;
    const list = element?.firstElementChild;
    if (element === null || list === null || list === undefined) return;
    const reader = readerInput(element);
    resting.current = () => !reader.recent();
    chosen.current = element.scrollTop;
    return listen(element, list, reader, {
      changed: () => keep(true),
      // The reader's own scroll takes the held row out of view; the row in view is held then,
      // before anything below it changes.
      scrolled: () => {
        chosen.current = element.scrollTop;
        const was = held.current;
        if (was !== null && scrolledOut(was, element)) held.current = heldRow(element);
        approached();
      },
    });
  }, [scroller]);
  // A page that lands while the reader scrolls can commit before the scroll event that says where
  // their scroll went, and a list that shrank in that commit pulls the scroll before the view reads
  // it: counted from the scroll before their last step, the write undid that step, 60 px in the
  // real window (pli_39f42f88). Before the commit, the page still shows the scroll they chose.
  const before = () => {
    const element = scroller.current;
    if (element !== null) chosen.current = element.scrollTop;
  };
  return { room, before };
}

/**
 * Hears what changes the list with no commit of its own: a row that grows or shrinks on its own,
 * as when its summary arrives, and the reader's scroll, whose rest it also tells as a change.
 * Returns what stops hearing them.
 *
 * The room is the list's padding, outside the content box watched here: set inside that box, it
 * changed the box again in the same delivery, which the browser reported as a ResizeObserver loop
 * (2026-12-14; pli_39f42f88).
 */
function listen(
  element: HTMLElement,
  list: Element,
  reader: ReturnType<typeof readerInput>,
  on: { changed: () => void; scrolled: () => void },
): () => void {
  const observer = new ResizeObserver(on.changed);
  observer.observe(list);
  let rest: ReturnType<typeof setTimeout> | undefined;
  const rested = () => {
    if (reader.recent()) rest = setTimeout(rested, motion.scrollRestMs);
    else on.changed();
  };
  const scrolled = () => {
    on.scrolled();
    clearTimeout(rest);
    rest = setTimeout(rested, motion.scrollRestMs);
  };
  element.addEventListener("scroll", scrolled, { passive: true });
  return () => {
    clearTimeout(rest);
    reader.stop();
    observer.disconnect();
    element.removeEventListener("scroll", scrolled);
  };
}
