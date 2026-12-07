import { useCallback, useRef } from "react";

/** Whether `element` hides content that only scrolling shows. */
const overflows = (element: HTMLElement): boolean =>
  element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight;

/**
 * Makes a scrolling region, such as a code block or an opened list, reachable by keyboard while it
 * has more to show than fits (ADE design system, "Accessibility"): it joins the focus order, so the
 * arrow keys scroll it. A region that fits stays out of the order, so a conversation of short code
 * blocks adds no stops. WebKit, unlike other engines, never focuses a scrolling region by itself.
 * The region draws its own inset ring. Returns the ref for the region.
 */
export function useScrollFocus<T extends HTMLElement>(): (element: T | null) => void {
  const stop = useRef<(() => void) | null>(null);
  return useCallback((element: T | null) => {
    stop.current?.();
    stop.current = null;
    if (element === null || typeof ResizeObserver !== "function") return;
    const update = () => {
      if (overflows(element)) element.tabIndex = 0;
      else element.removeAttribute("tabindex");
    };
    const resized = new ResizeObserver(update);
    resized.observe(element);
    // Streamed text grows the content without resizing the region.
    const changed = new MutationObserver(update);
    changed.observe(element, { childList: true, subtree: true, characterData: true });
    update();
    stop.current = () => {
      resized.disconnect();
      changed.disconnect();
    };
  }, []);
}
