import { type RefObject, useContext, useEffect } from "react";

import { OwnLayer } from "../presence-layers";

/** Whether `control` has the focus; a press of the pointer gives a button none in WebKit. */
export const holdsFocus = (control: Element): boolean => control === document.activeElement;

/**
 * Whether the focus is nowhere, or still on what leaves: WebKit takes it from an inert layer only
 * at its next rendering.
 */
function focusIsLost(): boolean {
  const focused = document.activeElement;
  return focused === null || focused === document.body || focused.closest("[inert]") !== null;
}

/**
 * Keeps the focus where a pressed control stood (ADE design patterns, "Keyboard"). The control
 * leaves with its `Presence` layer and drops the focus, so when `heldRef` says it had it, the first
 * button of `place`, in the layer that comes next or comes back, takes it. A person who moved the
 * focus on meanwhile keeps it where they put it.
 */
export function useKeptFocus(
  place: RefObject<HTMLElement | null>,
  heldRef: RefObject<boolean>,
): void {
  const leaving = useContext(OwnLayer)?.leaving === true;
  useEffect(() => {
    if (leaving || !heldRef.current) return;
    heldRef.current = false;
    if (focusIsLost()) place.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [leaving, place, heldRef]);
}
