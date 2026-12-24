import { onItsWay } from "./first-frame";

/**
 * Tells of each change of an element's content while a move of the element runs, on the frame after
 * the change is laid out: a size set in the frame's own resize delivery would reach whoever measures
 * the element, such as a virtual list, a frame late. Costs nothing on a frame where nothing changed,
 * and ends with the move.
 */
export function onContentResize(element: Element, move: Animation, changed: () => void): void {
  if (typeof ResizeObserver !== "function") return;
  const seen = new WeakSet<Element>();
  let asked = false;
  // Content that replaced what was there is seen as the old content's size goes.
  const watch = () => {
    for (const child of element.children) {
      if (seen.has(child)) continue;
      seen.add(child);
      observer.observe(child);
    }
  };
  const observer = new ResizeObserver(() => {
    if (asked) return;
    asked = true;
    requestAnimationFrame(() => {
      asked = false;
      if (!onItsWay(move)) return;
      watch();
      changed();
    });
  });
  const stop = () => observer.disconnect();
  move.addEventListener("finish", stop, { once: true });
  move.addEventListener("cancel", stop, { once: true });
  watch();
}
