import { type RefObject, useEffect, useRef } from "react";

import styles from "./scroll-edges.module.css";

/** The class that fades a scrolling element's marked edges; it goes with `useScrollEdges`. */
export const scrollEdgesClass = styles.edges;

/** Where a scrolled element hides content: above its top edge, below its bottom edge, or both. */
export interface ScrollEdges {
  readonly above: boolean;
  readonly below: boolean;
}

/**
 * Which edges hide content. A pixel of tolerance absorbs the fractional offsets WebKit reports at
 * either end of a scroll, so a list scrolled to its end shows no fade there.
 */
export function scrollEdges(metrics: {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}): ScrollEdges {
  return {
    above: metrics.scrollTop > 1,
    below: metrics.scrollTop + metrics.clientHeight < metrics.scrollHeight - 1,
  };
}

/**
 * Marks a scrolling list's edges that hide rows with `data-hidden-above` and `data-hidden-below`,
 * which `scrollEdgesClass` fades (ADE motion, "Scroll edges"). The marks follow the
 * scroll and every change of size, such as rows arriving or a narrower window, so no edge shows a
 * fade with nothing behind it. The attributes are the element's own, outside React's, so a scroll
 * renders nothing. Returns the ref for the scrolling element.
 */
export function useScrollEdges<T extends HTMLElement>(): RefObject<T | null> {
  const element = useRef<T>(null);
  useEffect(() => {
    const node = element.current;
    if (node === null) return;
    const mark = () => {
      const edges = scrollEdges(node);
      node.toggleAttribute("data-hidden-above", edges.above);
      node.toggleAttribute("data-hidden-below", edges.below);
    };
    mark();
    node.addEventListener("scroll", mark, { passive: true });
    if (typeof ResizeObserver !== "function") {
      return () => node.removeEventListener("scroll", mark);
    }
    // The list's height changes with the window; its content's height with the rows its direct
    // children hold, which come and go as the lists change.
    const sizes = new ResizeObserver(mark);
    const observeChildren = () => {
      sizes.disconnect();
      sizes.observe(node);
      for (const child of node.children) sizes.observe(child);
    };
    observeChildren();
    const children = new MutationObserver(() => {
      observeChildren();
      mark();
    });
    children.observe(node, { childList: true });
    return () => {
      node.removeEventListener("scroll", mark);
      sizes.disconnect();
      children.disconnect();
    };
  }, []);
  return element;
}
