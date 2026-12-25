import { type RefObject, useEffect } from "react";

/**
 * Closes something opened in place, such as a list above the working line, when the person presses
 * Escape or presses anywhere outside `opener` and `surface`, as a menu closes. It listens only while
 * `open`. Escape with the focus inside `surface`, such as in a long list the keys scroll, gives the
 * focus back to `opener` first: the surface goes inert as it leaves and would drop the focus to the
 * page. A focus anywhere else stays where it is.
 */
export function useDismiss(
  opener: RefObject<HTMLElement | null>,
  surface: RefObject<HTMLElement | null>,
  open: boolean,
  close: () => void,
): void {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (surface.current?.contains(document.activeElement) === true)
        opener.current?.focus({ preventScroll: true });
      close();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (![opener, surface].some((place) => place.current?.contains(target) === true)) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [opener, surface, open, close]);
}
