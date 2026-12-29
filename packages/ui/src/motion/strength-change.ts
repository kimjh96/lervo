import { motion } from "@lervo/design-tokens";

import { startMotion } from "./first-frame";
import { reducedMotion } from "./reduced-motion";

/**
 * How strong a status mark stands (ADE motion, "Working status"): whole and breathing while work
 * runs, whole and still while something waits on the person, at the breath's faintest while only
 * work left in the background runs, and gone.
 */
export type Strength = "breathing" | "whole" | "faint" | "none";

/** What names a mark's change of strength, so a holder that leaves does not take it for its own. */
export const STRENGTH = "strength";

/** The attribute a mark's stylesheet reads its strength from. */
const ATTRIBUTE = "data-strength";

/** A mark that shows a strength: its element, or the pseudo-element that draws it. */
export interface StrengthMark {
  readonly element: HTMLElement;
  readonly pseudoElement?: string | undefined;
}

/**
 * Gives a mark its strength and returns the fade that moves it there from the strength on screen,
 * over `duration`; `fade` is the last one, which this ends. A mark that had none stands at once, and
 * so does every change under reduced motion.
 */
export function changeStrength(
  { element, pseudoElement }: StrengthMark,
  strength: Strength,
  duration: number,
  fade: Animation | null,
): Animation | null {
  const before = element.getAttribute(ATTRIBUTE);
  if (before === strength) return fade;
  const opacity = () => Number(getComputedStyle(element, pseudoElement).opacity);
  const from = before === null ? null : opacity();
  fade?.cancel();
  element.setAttribute(ATTRIBUTE, strength);
  if (from === null || reducedMotion()) return null;
  const to = opacity();
  if (from === to) return null;
  return startMotion(element, [{ opacity: from }, { opacity: to }], {
    id: STRENGTH,
    duration,
    easing: motion.fadeEasing,
    ...(pseudoElement === undefined ? {} : { pseudoElement }),
  });
}
