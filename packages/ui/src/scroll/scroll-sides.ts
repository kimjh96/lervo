import { motionsOf, reducedMotion } from "../motion";

import styles from "./scroll-edges.module.css";
import { followFocus, followSize, useFollowed } from "./scroll-focus";

/** The class that fades a wide block's marked sides; it goes with `useScrollSides`. */
export const scrollSidesClass = styles.sides;

/** Where a block that scrolls sideways hides words: past its left side, its right side, or both. */
export interface ScrollSides {
  readonly left: boolean;
  readonly right: boolean;
}

/** Which sides hide words, with the pixel of tolerance `scrollEdges` takes at a scroll's ends. */
export function scrollSides(metrics: {
  scrollLeft: number;
  clientWidth: number;
  scrollWidth: number;
}): ScrollSides {
  return {
    left: metrics.scrollLeft > 1,
    right: metrics.scrollLeft + metrics.clientWidth < metrics.scrollWidth - 1,
  };
}

function followSides(element: HTMLElement): () => void {
  let marked: ScrollSides | null = null;
  const mark = () => {
    const sides = scrollSides(element);
    if (sides.left === marked?.left && sides.right === marked.right) return;
    // A block that shows with its words, as history does, shows with its fades; only a later change moves them.
    if (marked !== null && !reducedMotion()) element.toggleAttribute("data-fades-move", true);
    marked = sides;
    element.toggleAttribute("data-hidden-left", sides.left);
    element.toggleAttribute("data-hidden-right", sides.right);
  };
  // The mask goes once the fades of a block that came to fit are over, also when the block was
  // hidden meanwhile, which cancels them. A fade that turns back is cancelled too, and another runs.
  const rest = (event: TransitionEvent) => {
    if (event.target !== element || marked === null || marked.left || marked.right) return;
    if (motionsOf(element).length > 0) return;
    element.removeAttribute("data-fades-move");
  };
  element.addEventListener("scroll", mark, { passive: true });
  element.addEventListener("transitionend", rest);
  element.addEventListener("transitioncancel", rest);
  const stop = followSize(element, () => {
    followFocus(element);
    mark();
  });
  return () => {
    element.removeEventListener("scroll", mark);
    element.removeEventListener("transitionend", rest);
    element.removeEventListener("transitioncancel", rest);
    stop();
  };
}

/**
 * Marks the sides at which a block that scrolls sideways hides words with `data-hidden-left` and
 * `data-hidden-right`, which `scrollSidesClass` fades (ADE motion, "Scroll edges"), and keeps the
 * block in the focus order while it hides any, as `useScrollFocus` does. One reading of the size
 * serves both, since a conversation holds many blocks and a streamed one grows all the time.
 * Returns the ref for the scrolling element.
 */
export function useScrollSides<T extends HTMLElement>(): (element: T | null) => void {
  return useFollowed<T>(followSides);
}
