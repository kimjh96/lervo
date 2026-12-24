import { onItsWay } from "./first-frame";

/**
 * Tells of each change of an element's content while a move of the element runs, on the frame after
 * the change is laid out: a size set in the frame's own resize delivery would reach whoever measures
 * the element, such as a virtual list, a frame late. What joins the element or leaves it during the
 * move is its content too, such as the speaker line of a row that opens: only what was there as the
 * move began was watched, and what joined showed in the frame the move ended, 27 px (pli_f0b04699).
 * Costs nothing on a frame where nothing changed, and ends with the move.
 */
export function onContentResize(element: Element, move: Animation, changed: () => void): void {
  if (typeof ResizeObserver !== "function") return;
  let asked = false;
  const tell = () => {
    if (asked) return;
    asked = true;
    requestAnimationFrame(() => {
      asked = false;
      if (onItsWay(move)) changed();
    });
  };
  const sizes = new ResizeObserver(tell);
  // A part that joins is told of once it is laid out, as the parts there from the start are.
  const parts = new MutationObserver((changes) => {
    for (const { addedNodes } of changes)
      for (const node of addedNodes) if (node instanceof Element) sizes.observe(node);
  });
  for (const child of element.children) sizes.observe(child);
  parts.observe(element, { childList: true });
  const stop = () => {
    sizes.disconnect();
    parts.disconnect();
  };
  move.addEventListener("finish", stop, { once: true });
  move.addEventListener("cancel", stop, { once: true });
}
