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
 * such as a jump to an item, is written at once. The list scrolls by whole pixels, so the part of
 * a pixel a move cannot take is carried to the next.
 */
export function keptScroll(): KeptScroll {
  // The offset the virtualizer holds for the list, unknown until it first hears or writes one.
  let held: number | null = null;
  // The moves the virtualizer asked for since the last layout, and the heights that layout had.
  let asked = 0;
  let laidOut: { rows: number; below: number } | null = null;
  let carried = 0;
  let scrolling = false;
  let tell: Heard | null = null;
  const write = (element: HTMLElement, distance: number) => {
    const total = distance + carried;
    const moved = Math.round(total);
    carried = total - moved;
    if (moved !== 0) element.scrollBy({ top: moved });
  };
  return {
    observeElementOffset: (instance, heard) => {
      tell = heard;
      return observeElementOffset(instance, (top, isScrolling) => {
        const element = instance.scrollElement;
        held = element === null ? top : fromStart(element);
        scrolling = isScrolling;
        heard(held, isScrolling);
      });
    },
    scrollToFn: (offset, options, instance) => {
      const element = instance.scrollElement;
      const target = offset + (options.adjustments ?? 0);
      if (element === null) return;
      if (held === null || options.behavior === "smooth") {
        const top = target - span(element);
        element.scrollTo(
          options.behavior === undefined ? { top } : { top, behavior: options.behavior },
        );
        held = target;
        return;
      }
      const distance = target - held;
      held = target;
      if (laidOut !== null && instance.getTotalSize() !== laidOut.rows) asked += distance;
      else write(element, distance);
    },
    settle: (element, rows, below, end) => {
      const grown = laidOut === null ? 0 : rows + below - laidOut.rows - laidOut.below;
      laidOut = { rows, below };
      if (end) carried = 0;
      else write(element, asked - grown);
      asked = 0;
      // The virtualizer hears the list's offset from its scroll events, and a list that only grew
      // under a view kept in place sends none.
      const offset = fromStart(element);
      if (tell !== null && (held === null || Math.abs(offset - held) >= 0.5)) {
        held = offset;
        tell(offset, scrolling);
      }
    },
  };
}

/** How far the scroll position at the list's start lies below zero, the end's position. */
function span(element: HTMLElement): number {
  return element.scrollHeight - element.clientHeight;
}

/** How far the view stands below the list's start, the offset the virtualizer counts. */
function fromStart(element: HTMLElement): number {
  return element.scrollTop + span(element);
}
