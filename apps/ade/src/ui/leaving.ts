import { motion } from "../design/generated/motion";
import { reducedMotion } from "./reduced-motion";

/** What marks a Presence layer, so a place tells its own layers from those of a nested place. */
export const LAYER = "data-layer";

/**
 * The fades of an element that comes and goes: its own, and those of glass that rose, which
 * arrives and leaves on its surface and on what the surface holds (ADE motion, principle 13). A
 * loop never ends, so it is never counted, and a Presence layer nested deeper has its own.
 */
export function fadesOf(element: Element): Animation[] {
  return element.getAnimations({ subtree: true }).filter((animation) => {
    const effect = animation.effect;
    let target = effect !== null && "target" in effect ? (effect as KeyframeEffect).target : null;
    if (animation.effect?.getComputedTiming().iterations === Infinity) return false;
    for (let depth = 0; target !== null && depth <= 2; depth += 1) {
      if (target === element) return true;
      if (target.hasAttribute(LAYER)) return false;
      target = target.parentElement;
    }
    return false;
  });
}

const targetOf = (animation: Animation): HTMLElement | null => {
  const effect = animation.effect;
  const target = effect !== null && "target" in effect ? (effect as KeyframeEffect).target : null;
  return target instanceof HTMLElement ? target : null;
};

/** The opacities an element's cut-off arrival had reached, which its leaving starts from. */
const frozen = new WeakMap<Element, readonly (readonly [HTMLElement, number])[]>();

/**
 * Marks an element as leaving, from the opacity on screen (ADE motion, rule 3). A leaving keyframe
 * defines only its end, so it starts from the element's own opacity: an arrival cut off at 15%
 * flashed whole and then faded. The arrival still runs while the mark is unset, so each fade's
 * value is written as its element's own before the mark ends it. The caller must not render
 * `data-leaving` itself, or the arrival ends before its value is read.
 */
export function markLeaving(element: HTMLElement, value = ""): void {
  const values = fadesOf(element)
    .map(targetOf)
    .filter((target) => target !== null)
    .map((target) => [target, Number(getComputedStyle(target).opacity)] as const)
    .filter(([, opacity]) => opacity < 1);
  for (const [target, opacity] of values) target.style.opacity = String(opacity);
  frozen.set(element, values);
  // A delay that held its arrival back belongs to the arrival: kept, it held the leaving back as
  // long, so the reply card's arrow stayed whole 120 ms after the last letter left (pli_0c90936b).
  element.style.removeProperty("animation-delay");
  element.setAttribute("data-leaving", value);
}

/** Ends an element's leaving mark, and the opacities its leaving started from. */
export function unmarkLeaving(element: HTMLElement): void {
  element.removeAttribute("data-leaving");
  for (const [target] of frozen.get(element) ?? []) target.style.removeProperty("opacity");
  frozen.delete(element);
}

/**
 * Turns an element that comes back while it leaves around where it is (ADE motion, principle 6):
 * it ends its leaving and fades in from the opacity on screen, over the part of `enter` that is
 * left, instead of showing whole in one frame.
 */
export function turnBack(element: HTMLElement): void {
  const opacity = Number(getComputedStyle(element).opacity);
  unmarkLeaving(element);
  if (opacity >= 1 || reducedMotion() || typeof element.animate !== "function") return;
  element.animate([{ opacity }, { opacity: 1 }], {
    duration: motion.enterMs * (1 - opacity),
    easing: motion.fadeEasing,
  });
}

/**
 * Fades in from where it was each part of an element whose leaving ran backward to its start: an
 * arrival that was cut off reached only part of its opacity, which its leaving started from.
 */
export function fadeOnFromFrozen(element: HTMLElement): void {
  const values = frozen.get(element) ?? [];
  unmarkLeaving(element);
  if (reducedMotion()) return;
  for (const [target, opacity] of values)
    target.animate([{ opacity }, { opacity: 1 }], {
      duration: motion.enterMs * (1 - opacity),
      easing: motion.fadeEasing,
    });
}
