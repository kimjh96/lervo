import { observeElementOffset, type Virtualizer } from "@tanstack/react-virtual";

type List = Virtualizer<HTMLDivElement, Element>;
type Heard = (offset: number, isScrolling: boolean) => void;

/** The virtualizer's scroll observer and scroll writes, which keep the reader's own scroll. */
interface KeptScroll {
  observeElementOffset: (instance: List, heard: Heard) => (() => void) | undefined;
  scrollToFn: (
    offset: number,
    options: { adjustments?: number; behavior?: ScrollBehavior },
    instance: List,
  ) => void;
  /**
   * Applies what the browser did not keep, once a layout commits the list's rows at `rows` px with
   * `below` px of room under them. At the live `end` the browser keeps the end, so nothing is
   * written there.
   */
  settle: (element: HTMLElement, rows: number, below: number, end: boolean) => void;
}

/**
 * The conversation scrolls from its end: its scroller lays out from the bottom (`column-reverse`),
 * so the browser keeps the view's distance from the end whenever the list grows or shrinks above
 * the view, in the same layout and on the thread that scrolls.
 *
 * The virtualizer counts offsets from the list's top and keeps the row the reader is on in place
 * by moving that offset by what was measured, added, or dropped above it. It wrote each move to
 * the list while the platform scrolled it on its own thread, and every write landed a frame late
 * or replaced the user's step: the rows jumped and jumped back as the reader scrolled
 * (pli_40fa7ee0). Here the browser has already made those moves, so a move is written only for
 * what it did not make: the part the list's height changed by that the virtualizer did not ask
 * for, such as a row growing below the reader or the dock rising while they read. A move is
 * applied in the layout that commits the height it answers; a move asked with no height to come,
 * such as a jump to an item, is written at once.
 *
 * The list scrolls by whole pixels while its rows keep their exact heights, so a move is rarely a
 * whole pixel. The part of a pixel a move cannot take is laid out as room under the rows instead
 * (`REMAINDER`): that room grows the list below the view, which the browser keeps as it keeps any
 * growth there, so the move and the room together put the rows where the move puts them, to the
 * fraction of a pixel. Carried to the next move instead, that part stood between where the rows
 * were and where they should be: a later page that landed below the reader moved their row by the
 * change in it, up to a pixel and past one on Linux (pli_c053a5bb). At the live end the room is
 * none, so the conversation's end stays on the dock's room (pli_ddb19275).
 *
 * The browser keeps the distance from the end only while the list has room for it above the view.
 * A list that shrinks below the view by more than lies above it, as when a window that waited out
 * the reader's scroll drops its newest pages, stops the view at its start, and that stop is a move
 * the browser made itself. Counted as not made, the view was moved again by what was dropped and
 * left the reader's row (pli_293eb314).
 */
export function keptScroll(): KeptScroll {
  // The offset the virtualizer holds for the list, unknown until it first hears or writes one.
  let held: number | null = null;
  // The moves the virtualizer asked for since the last layout, and the heights that layout had.
  let asked = 0;
  let laidOut: { rows: number; below: number } | null = null;
  // The part of a pixel the scroll could not take, laid out under the rows, from 0 up to 1.
  let remainder = 0;
  // How far the view stood below the list's start, and its scroll position, when last heard or
  // written, which a layout's own moves change.
  let room: number | null = null;
  let at: number | null = null;
  const mark = (element: HTMLElement) => {
    room = fromStart(element);
    at = element.scrollTop;
  };
  let scrolling = false;
  let tell: Heard | null = null;
  // The virtualizer, whose measures can run ahead of the layout that commits.
  let list: List | null = null;
  const lay = (element: HTMLElement, next: number) => {
    if (next !== remainder) element.style.setProperty(REMAINDER, `${String(next)}px`);
    remainder = next;
  };
  const write = (element: HTMLElement, distance: number) => {
    const total = remainder + distance;
    const moved = Math.floor(total);
    lay(element, total - moved);
    if (moved !== 0) element.scrollBy({ top: moved });
    mark(element);
  };
  // The virtualizer keeps the target of its own write when it hears that write back, a part of a
  // pixel the list could not take included, and measures its next move from there. Held as the
  // whole pixel the list took instead, the next move was off by that part and moved the reader's
  // row by a pixel when an earlier page landed (pli_293eb314).
  const hear = (instance: List, heard: Heard, offset: number, isScrolling: boolean) => {
    heard(offset, isScrolling);
    held = instance.scrollOffset ?? offset;
  };
  return {
    observeElementOffset: (instance, heard) => {
      tell = heard;
      list = instance;
      return observeElementOffset(instance, (top, isScrolling) => {
        const element = instance.scrollElement;
        if (element !== null) mark(element);
        scrolling = isScrolling;
        hear(instance, heard, element === null ? top : fromStart(element), isScrolling);
      });
    },
    scrollToFn: (offset, options, instance) => {
      const element = instance.scrollElement;
      list = instance;
      const target = offset + (options.adjustments ?? 0);
      if (element === null) return;
      if (held === null || options.behavior === "smooth") {
        const top = target - span(element);
        element.scrollTo(
          options.behavior === undefined ? { top } : { top, behavior: options.behavior },
        );
        held = target;
        mark(element);
        return;
      }
      const distance = target - held;
      held = target;
      if (laidOut !== null && instance.getTotalSize() !== laidOut.rows) asked += distance;
      else write(element, distance);
    },
    settle: (element, rows, below, end) => {
      // A row can be measured in the commit of a layout rendered before it, as a row that mounts
      // measures itself as it attaches: that layout keeps the heights it was rendered with, and the
      // virtualizer renders again with the measure. The layout that commits the measure settles
      // all of it at once: what the list grew by across both layouts and every move asked for in
      // them. Settled apart, this layout's growth went without the moves asked for it, which the
      // measure's own moves held back: the view moved by an earlier page that landed above the
      // reader and moved back a layout later, two writes in the reader's step (pli_c053a5bb).
      // Written in this layout, the moves moved the view by a height that had not changed
      // (pli_293eb314).
      if (list !== null && list.getTotalSize() !== rows) return;
      const grown = laidOut === null ? 0 : rows + below - laidOut.rows - laidOut.below;
      laidOut = { rows, below };
      if (end) lay(element, 0);
      else {
        const stopped = stoppedAtStart(element, room, at, grown) - stoppedAtEnd(element, at);
        write(element, asked - grown - stopped);
      }
      mark(element);
      asked = 0;
      // The virtualizer hears the list's offset from its scroll events, and a list that only grew
      // under a view kept in place sends none.
      const offset = fromStart(element);
      if (list !== null && tell !== null) {
        if (held === null || Math.abs(offset - held) >= 0.5) hear(list, tell, offset, scrolling);
      }
    },
  };
}

/** The scroller's room under its rows for the part of a pixel a move could not take. */
const REMAINDER = "--scroll-remainder";

/**
 * How far the browser moved the view towards the end by stopping it at the list's start, when the
 * list shrank, `-grown`, by more than the `room` above the view. The browser stops a scroll position,
 * and those are whole pixels, so the stop is read from the position it moved from, `top`, as at the
 * end. Counted instead as the rows' drop past the room, a part of a pixel the browser never moved
 * was taken as moved: the rows stood where the list's rounded height put them, and a reader resting
 * at the start saw their row move by the change in that part when a later page dropped below them,
 * 0.078 and 0.797 px with nothing written (pli_b157f0b4). Read from the position, what the stop
 * could not take is a part of a pixel the write lays out as room, as for any move; when that room
 * rounds the list's height up a pixel, the browser keeps it below the view, and the write takes
 * that pixel back so the reader stays at the start.
 */
function stoppedAtStart(
  element: HTMLElement,
  room: number | null,
  top: number | null,
  grown: number,
): number {
  if (room === null || top === null || fromStart(element) >= 0.5 || -grown <= room) return 0;
  return element.scrollTop - top;
}

/**
 * How far the browser moved the view towards the start by stopping it at the list's end. A list
 * whose height is not a whole pixel can end past zero, as Linux WebKit ended one at 1; a layout that
 * changes the height ends it elsewhere, and the browser stops a view that stood past zero there. Only
 * a view at the end stands past zero, so a change between two such positions is the browser's own,
 * never the reader's. Counted as not made, the write moved the reader's row by that pixel when a
 * later page landed below them (pli_c053a5bb).
 */
function stoppedAtEnd(element: HTMLElement, top: number | null): number {
  if (top === null || top < 0 || element.scrollTop < 0) return 0;
  return top - element.scrollTop;
}

/** How far the scroll position at the list's start lies below zero, the end's position. */
function span(element: HTMLElement): number {
  return element.scrollHeight - element.clientHeight;
}

/** How far the view stands below the list's start, the offset the virtualizer counts. */
function fromStart(element: HTMLElement): number {
  return element.scrollTop + span(element);
}
