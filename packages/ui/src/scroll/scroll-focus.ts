import { useCallback, useRef } from "react";

/** Whether `element` hides content that only scrolling shows. */
const overflows = (element: HTMLElement): boolean =>
  element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight;

/** Puts a scrolling region into the focus order while it hides something, and out of it else. */
export function followFocus(element: HTMLElement): void {
  if (overflows(element)) element.tabIndex = 0;
  else element.removeAttribute("tabindex");
}

/** Runs `update` now and whenever the region or what it holds may have changed its size. */
export function followSize(element: HTMLElement, update: () => void): () => void {
  if (typeof ResizeObserver !== "function") return () => undefined;
  const resized = new ResizeObserver(update);
  resized.observe(element);
  // Streamed text grows the content without resizing the region.
  const changed = new MutationObserver(update);
  changed.observe(element, { childList: true, subtree: true, characterData: true });
  update();
  return () => {
    resized.disconnect();
    changed.disconnect();
  };
}

/** A ref that runs `follow` for the element it is given, and what `follow` answers as it leaves. */
export function useFollowed<T extends HTMLElement>(
  follow: (element: T) => () => void,
): (element: T | null) => void {
  const stop = useRef<(() => void) | null>(null);
  return useCallback(
    (element: T | null) => {
      stop.current?.();
      stop.current = element === null ? null : follow(element);
    },
    [follow],
  );
}

const focusFollows = (element: HTMLElement) => followSize(element, () => followFocus(element));

/**
 * Makes a scrolling region, such as a code block or an opened list, reachable by keyboard while it
 * has more to show than fits (ADE design system, "Accessibility"): it joins the focus order, so the
 * arrow keys scroll it. A region that fits stays out of the order, so a conversation of short code
 * blocks adds no stops. WebKit, unlike other engines, never focuses a scrolling region by itself.
 * The region draws its own inset ring. Returns the ref for the region.
 */
export function useScrollFocus<T extends HTMLElement>(): (element: T | null) => void {
  return useFollowed<T>(focusFollows);
}
