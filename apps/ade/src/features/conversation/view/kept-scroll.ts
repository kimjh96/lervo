import { elementScroll, observeElementOffset, type Virtualizer } from "@tanstack/react-virtual";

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
}

/**
 * The virtualizer keeps the row the reader is on in place by moving the list by what was added,
 * dropped, or measured above it, and it writes that move as an offset: where it last heard the
 * list was, plus the move. A wheel moves the list before its scroll event arrives, so an offset
 * written in between undid that wheel step, and the rows jumped by it or the step was lost
 * (pli_8ba71878). Every write but a smooth one is made by its distance instead: from the offset
 * the virtualizer last heard or wrote to the offset it asks for, applied to wherever the list is.
 * The list scrolls by whole pixels, so the part of a pixel a move cannot take is carried to the
 * next, and rows never drift from where they were measured.
 */
export function keptScroll(): KeptScroll {
  // The offset the virtualizer holds for the list, unknown until it first hears or writes one.
  let held: number | null = null;
  // The list stands at held - carried: the part of a pixel the last moves could not take.
  let carried = 0;
  return {
    observeElementOffset: (instance, heard) =>
      observeElementOffset(instance, (offset, isScrolling) => {
        held = offset;
        carried = 0;
        heard(offset, isScrolling);
      }),
    scrollToFn: (offset, options, instance) => {
      const element = instance.scrollElement;
      const target = offset + (options.adjustments ?? 0);
      if (held === null || options.behavior === "smooth" || element === null) {
        elementScroll(offset, options, instance);
        held = target;
        carried = 0;
        return;
      }
      const distance = target - held + carried;
      const moved = Math.round(distance);
      carried = distance - moved;
      held = target;
      if (moved === 0) return;
      const from = element.scrollTop;
      element.scrollBy({ top: moved });
      // A move past either end stops there, and the virtualizer then holds where the list stopped.
      held += element.scrollTop - (from + moved);
    },
  };
}
