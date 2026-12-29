// How strongly a mark drawn in layers shows, such as a status ring or the status line's dot: each
// layer is a pseudo-element, and the layers' strengths add (ADE motion, "Working status").

const LAYERS = ["::before", "::after"] as const;

/** The strength of what `mark` draws, before its own opacity and its ancestors'. */
export function drawnStrength(mark: Element): number {
  let strength = 0;
  for (const element of [mark, ...mark.querySelectorAll("*")]) {
    let within = 1;
    for (let box = element; box !== mark && box.parentElement !== null; box = box.parentElement)
      within *= Number(getComputedStyle(box).opacity);
    for (const layer of LAYERS) {
      const style = getComputedStyle(element, layer);
      if (style.content !== "none") strength += within * Number(style.opacity);
    }
  }
  return strength;
}
