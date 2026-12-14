import { observeElementOffset, type Virtualizer } from "@tanstack/react-virtual";

type List = Virtualizer<HTMLDivElement, Element>;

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
export const fromEndScroll = {
  /** Hears the view's distance from the end, the offset the virtualizer counts. */
  observeElementOffset: (instance: List, heard: (offset: number, scrolling: boolean) => void) =>
    observeElementOffset(instance, (top, scrolling) => heard(-top, scrolling)),
  /**
   * Moves the view to a distance from the end, for a scroll the interface asks for itself, such as
   * revealing a question. The virtualizer asks for no other move: it never corrects the view for a
   * row's measured height (`keepsView`).
   */
  scrollToFn: (
    offset: number,
    options: { adjustments?: number; behavior?: ScrollBehavior },
    instance: List,
  ) => {
    const top = -(offset + (options.adjustments ?? 0));
    instance.scrollElement?.scrollTo(
      options.behavior === undefined ? { top } : { top, behavior: options.behavior },
    );
  },
};

/**
 * Stops the virtualizer from moving the view when it measures a row: the browser already kept
 * the reader's place for every change above the view, and a change below it is one the list holds
 * until the reader returns to the live end (`useHeldWindow`). The virtualizer reads this from its
 * instance, not its options.
 */
export function keepsView(list: List): void {
  list.shouldAdjustScrollPositionOnItemSizeChange = never;
}

const never = () => false;
