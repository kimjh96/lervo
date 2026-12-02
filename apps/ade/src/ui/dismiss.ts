import { type RefObject, useEffect } from "react";

/**
 * Closes something opened in place, such as a list above the working line, when the person presses
 * Escape or presses anywhere outside `place`, as a menu closes. It listens only while `open`.
 */
export function useDismiss(
  place: RefObject<HTMLElement | null>,
  open: boolean,
  close: () => void,
): void {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const onPointer = (event: PointerEvent) => {
      if (place.current !== null && !place.current.contains(event.target as Node)) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [place, open, close]);
}
