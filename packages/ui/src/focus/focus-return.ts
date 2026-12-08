import { type RefObject, useLayoutEffect, useState } from "react";

/** The overlays open now, each with the control that focus returns to when it closes. */
const openers = new WeakMap<Element, HTMLElement>();

/**
 * The control focus returns to when an overlay opened now closes: the focused element, or, when
 * the focus is inside another overlay, that overlay's own opener, so a dialog that a menu opened
 * returns to the control that opened the menu rather than to the menu, which is gone by then.
 */
function currentOpener(): HTMLElement | null {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement) || focused === document.body) return null;
  for (let node: Element | null = focused; node !== null; node = node.parentElement) {
    const opener = openers.get(node);
    if (opener !== undefined) return opener;
  }
  return focused;
}

/**
 * Gives focus back to the control that opened `overlay` when the overlay closes (ADE design
 * patterns, "Keyboard"). The opener is read while the overlay first renders, before any field in it
 * takes focus. Focus returns only while it is still in the overlay or nowhere, so an overlay that
 * closes because the person moved on never pulls the focus back. It returns without scrolling: a
 * menu that closed because the person scrolled its control away leaves the view where they put it,
 * and the next key goes on from the control.
 */
export function useFocusReturn(overlay: RefObject<HTMLElement | null>): void {
  const [opener] = useState(currentOpener);
  useLayoutEffect(() => {
    const element = overlay.current;
    if (element === null || opener === null) return;
    openers.set(element, opener);
    return () => {
      openers.delete(element);
      const focused = document.activeElement;
      const lost = focused === null || focused === document.body || element.contains(focused);
      if (lost && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [overlay, opener]);
}
