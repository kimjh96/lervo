import { observeElementOffset, type Virtualizer } from "@tanstack/react-virtual";

type List = Virtualizer<HTMLDivElement, Element>;

type Heard = (offset: number, scrolling: boolean) => void;

interface FromEndScroll {
  /** Hears the view's distance from the end, the offset the virtualizer counts. */
  observeElementOffset: (instance: List, heard: Heard) => () => void;
  /**
   * Moves the view to a distance from the end, for a scroll the interface asks for itself, such as
   * revealing a question. The virtualizer asks for no other move: it never corrects the view for a
   * row's measured height (`keepsView`).
   */
  scrollToFn: (
    offset: number,
    options: { adjustments?: number; behavior?: ScrollBehavior },
    instance: List,
  ) => void;
  /**
   * Brings the virtualizer the view's distance from the end at `scrollTop`, for a scroll the view
   * wrote itself or writes once the commit shows the room it was decided with: its scroll event
   * comes after the commit that must choose its rows from it (`useKeptPlace`). The event then
   * brings the same distance, which the virtualizer ignores.
   */
  hear: (list: List, scrollTop: number) => void;
}

/**
 * The virtualizer's view of a conversation counted from its end (ADE motion, "Following the
 * stream").
 *
 * The scroller lays out from its end (`column-reverse`), so the browser keeps the view's distance
 * from the end whenever anything above the view changes: an earlier page lands, a row mounts at
 * its own height, a row scrolled past unmounts. It does so in the layout that makes the change and
 * on the thread that scrolls, so the reader's rows never move for it.
 *
 * The virtualizer counts its items from the end too: its first item is the conversation's newest,
 * and its offset is the view's distance from the end. Both counts then agree with what the browser
 * keeps, and nothing the browser keeps changes the offset: the virtualizer never has to move the
 * view to follow a change. Counted from the start, every change above the view moved the offset
 * the virtualizer held, and the scroll writes that answered it landed a frame late or over the
 * reader's next step (pli_40fa7ee0, pli_293eb314, pli_39f42f88).
 */
export function fromEndScroll(): FromEndScroll {
  let heard: Heard | null = null;
  return {
    observeElementOffset: (instance, cb) => {
      heard = cb;
      const stop = observeElementOffset(instance, (top, scrolling) => cb(-top, scrolling));
      return () => {
        stop?.();
        if (heard === cb) heard = null;
      };
    },
    scrollToFn: (offset, options, instance) => {
      const top = -(offset + (options.adjustments ?? 0));
      instance.scrollElement?.scrollTo(
        options.behavior === undefined ? { top } : { top, behavior: options.behavior },
      );
    },
    hear: (list, scrollTop) => heard?.(-scrollTop, list.isScrolling),
  };
}

/**
 * Stops the virtualizer from moving the view when it measures a row: the browser already kept
 * the reader's place by its end layout for every change above the view, and the view keeps it for
 * every change below the reader's rows (`useKeptPlace`). The virtualizer reads this from its
 * instance, not its options.
 */
export function keepsView(list: List): void {
  list.shouldAdjustScrollPositionOnItemSizeChange = never;
}

const never = () => false;
