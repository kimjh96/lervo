import { type RefObject, useEffect, useMemo, useRef } from "react";

/** Moves the view by a size adjustment, counted from the end. */
type Adjust = (
  element: HTMLDivElement | null,
  by: number,
  options: { behavior?: ScrollBehavior },
) => void;

/** The scroll writes of the list's own, and how it tells their read-back from the reader's scroll. */
export interface OwnScroll {
  /**
   * Moves the view away from the end by a size adjustment, from wherever it stands now: written
   * from the offset the virtualizer last heard, it undid a scroll the reader made since. Rows
   * measure in fractions of a pixel and a scroll lands on whole ones, so each move is whole pixels
   * and the fraction left goes into the next: dropped, it moved a kept line by a pixel over one
   * opening.
   */
  readonly adjust: Adjust;
  /** Notes a write of the list's own to the scroll offset `top`, before it is written. */
  readonly writes: (top: number) => void;
  /**
   * Whether the element stands where the list's last write landed, which its scroll then brings
   * back; each scroll heard ends the write. Taken as the reader's, the read-back of each adjustment
   * at rest started a scroll that stopped the rows measured below (`measuredBelow`).
   */
  readonly heard: (element: HTMLElement) => boolean;
}

/** The list's own scroll writes, the one owner of where the last one lands. */
export function useOwnScroll(): OwnScroll {
  const wrote = useRef<number | null>(null);
  const owed = useRef(0);
  return useMemo(
    () => ({
      adjust: (element, by, options) => {
        if (element === null) return;
        const want = by + owed.current;
        const move = Math.round(want);
        owed.current = want - move;
        if (move === 0) return;
        wrote.current = element.scrollTop - move;
        element.scrollBy({ top: -move, ...options });
      },
      writes: (top) => {
        wrote.current = top;
      },
      heard: (element) => {
        const own = wrote.current !== null && Math.abs(element.scrollTop - wrote.current) < 1;
        wrote.current = null;
        return own;
      },
    }),
    [],
  );
}

/** The reader's inputs that end a held row: each scrolls or presses something else. */
const NEXT_INPUTS = ["pointerdown", "wheel", "touchstart", "keydown"] as const;

/**
 * Holds the top of the row the reader last pressed a line open or closed in (`aria-expanded`)
 * until their next input: each change of the row's height moves the view by as much, so the line
 * stays under their pointer, at the live end too. The row is in view, so the virtualizer's own
 * adjustment, which takes only rows below the view, never counts it twice.
 */
export function useHeldRow(scroller: RefObject<HTMLDivElement | null>, adjust: Adjust): void {
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    let held: ResizeObserver | null = null;
    const release = () => {
      held?.disconnect();
      held = null;
    };
    const press = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      const row = target?.closest("[aria-expanded]")?.closest("[data-index]");
      if (row === null || row === undefined) return;
      release();
      // Read before the press renders, so the row's first change counts from its height as pressed.
      let was = row.getBoundingClientRect().height;
      held = new ResizeObserver(([entry]) => {
        const size = entry?.borderBoxSize[0]?.blockSize;
        if (size === undefined) return;
        adjust(element, size - was, {});
        was = size;
      });
      held.observe(row);
    };
    for (const input of NEXT_INPUTS) element.addEventListener(input, release, { passive: true });
    element.addEventListener("click", press);
    return () => {
      for (const input of NEXT_INPUTS) element.removeEventListener(input, release);
      element.removeEventListener("click", press);
      release();
    };
  }, [scroller, adjust]);
}
