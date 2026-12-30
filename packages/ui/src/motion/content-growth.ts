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

/**
 * How near `returnTo` comes to the moment it looks for, in ms. Text flows in over many frames, each
 * of which takes the move back, so what each misses by adds up: 0.5 ms a time came to 3 px.
 */
const NEAR_MS = 0.01;

/**
 * Takes a move back to the moment its easing had gone `part` of the way, and answers by how many ms.
 * A move whose target went farther then goes on from the size on screen, without a step and without
 * starting its easing over.
 */
export function returnTo(move: Animation, part: number): number {
  const now = Number(move.currentTime);
  let early = 0;
  let late = now;
  while (late - early > NEAR_MS) {
    const middle = (early + late) / 2;
    move.currentTime = middle;
    if ((move.effect?.getComputedTiming().progress ?? 0) < part) early = middle;
    else late = middle;
  }
  move.currentTime = late;
  return now - late;
}
