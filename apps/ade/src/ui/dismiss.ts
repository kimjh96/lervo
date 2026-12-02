import { type RefObject, useEffect } from "react";

/**
 * Closes something opened in place, such as a list above the working line, when the person presses
 * Escape or presses anywhere outside `places`, as a menu closes. It listens only while `open`.
 */
export function useDismiss(
  places: readonly RefObject<HTMLElement | null>[],
  open: boolean,
  close: () => void,
): void {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!places.some((place) => place.current?.contains(target) === true)) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [places, open, close]);
}
