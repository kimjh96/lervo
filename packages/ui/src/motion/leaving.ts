import { motion } from "@lervo/design-tokens";

import { animate, motionsOf } from "./ended";
import { startMotion, startOnItsFrame } from "./first-frame";
import { reducedMotion } from "./reduced-motion";
import { STRENGTH } from "./strength-change";

/** What marks a Presence layer, so a place tells its own layers from those of a nested place. */
export const LAYER = "data-layer";

/**
 * The fades of an element that comes and goes: its own, and those of glass that rose, which
 * arrives and leaves on its surface and on what the surface holds (ADE motion, principle 13). A
 * loop never ends, so it is never counted, and a Presence layer nested deeper has its own.
 *
 * A transition is a control's change of state, such as a button's fill as the pointer enters it,
 * never the element's coming or going. Counted, it held a leaving on a change the leaving itself
 * ends: "Jump to latest" left while its fill moved under the pointer, the leaving's `inert` ended
 * the hover, the cancelled fill never finished, and the button stayed on screen, leaving and inert,
 * until the room closed (pli_c56ccb77). A status mark's change of strength (`useStrength`) is a
 * change of state in the same way.
 */
export function fadesOf(element: Element): Animation[] {
  return motionsOf(element, { subtree: true }).filter((animation) => {
    const effect = animation.effect;
    let target = effect !== null && "target" in effect ? (effect as KeyframeEffect).target : null;
    if ("transitionProperty" in animation) return false;
    if (animation.id === STRENGTH) return false;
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

/**
 * The pseudo-element a motion moves, such as the layer a floating card's glass is, or null when it
 * moves its element itself.
 */
export const pseudoOf = (animation: Animation): string | null =>
  (animation.effect as KeyframeEffect | null)?.pseudoElement ?? null;

/** Whether a fade moves opacity, as a layer's own arrival and leaving do, and glass does not. */
const movesOpacity = (animation: Animation) => {
  const effect = animation.effect;
  return (
    effect !== null &&
    "getKeyframes" in effect &&
    (effect as KeyframeEffect).getKeyframes().some((keyframe) => "opacity" in keyframe)
  );
};

/** A value a leaving wrote on a target, over the target's own inline value it hides. */
interface Held {
  readonly value: string;
  readonly own: string;
}

/**
 * The values an element's leaving holds on each of its targets, by CSS name: the opacities its
 * cut-off arrival had reached, and every value a restart held on screen. Each is let go when the
 * element comes back; a restart once held a rising row's transform and let only opacity go, so the
 * row stayed low (Bora, pli_65b9760e).
 */
const frozen = new WeakMap<Element, Map<HTMLElement, Map<string, Held>>>();

/** Writes values on a target as its own inline values, keeping the inline values they hide. */
function hold(element: Element, target: HTMLElement, values: Readonly<Record<string, string>>) {
  const targets = frozen.get(element) ?? new Map<HTMLElement, Map<string, Held>>();
  frozen.set(element, targets);
  const held = targets.get(target) ?? new Map<string, Held>();
  targets.set(target, held);
  for (const [name, value] of Object.entries(values)) {
    held.set(name, { value, own: held.get(name)?.own ?? target.style.getPropertyValue(name) });
    target.style.setProperty(name, value);
  }
}

/**
 * Marks an element as leaving, from the opacity on screen (ADE motion, rule 3). A leaving keyframe
 * defines only its end, so it starts from the element's own opacity: an arrival cut off at 15%
 * flashed whole and then faded. The arrival still runs while the mark is unset, so each fade's
 * value is written as its element's own before the mark ends it. The caller must not render
 * `data-leaving` itself, or the arrival ends before its value is read.
 */
export function markLeaving(element: HTMLElement, value = ""): void {
  const fades = fadesOf(element);
  const values = fades
    .map(targetOf)
    .filter((target) => target !== null)
    .map((target) => [target, getComputedStyle(target).opacity] as const)
    .filter(([, opacity]) => Number(opacity) < 1);
  for (const [target, opacity] of values) hold(element, target, { opacity });
  // A fade a script started, such as the turn of content that came back, would keep running over
  // the leaving; the mark ends the stylesheet's own.
  for (const fade of fades) if (!("animationName" in fade) && movesOpacity(fade)) fade.cancel();
  // A delay that held its arrival back belongs to the arrival: kept, it held the leaving back as
  // long, so the reply card's arrow stayed whole 120 ms after the last letter left (pli_0c90936b).
  element.style.removeProperty("animation-delay");
  element.setAttribute("data-leaving", value);
}

/** What a keyframe says besides the properties it moves. */
const TIMING = new Set(["offset", "computedOffset", "easing", "composite"]);

/**
 * The CSS name of a keyframe's property: `backdrop-filter`, or `-webkit-backdrop-filter` for the
 * prefixed one a build writes beside it, whose keyframe name has no leading capital.
 */
const cssNameOf = (property: string) =>
  property
    .replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)
    .replace(/^webkit-/u, "-webkit-");

/** The keyframe name of a CSS property, `cssNameOf` turned around. */
const keyframeNameOf = (name: string) =>
  name.replace(/^-/u, "").replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());

/**
 * The values on screen of every property a motion moves, by their CSS names, on its target or on the
 * target's pseudo-element it moves.
 */
export function valuesOnScreen(animation: Animation): Record<string, string> {
  const target = targetOf(animation);
  const effect = animation.effect;
  if (target === null || effect === null || !("getKeyframes" in effect)) return {};
  const style = getComputedStyle(target, pseudoOf(animation));
  const values: Record<string, string> = {};
  for (const frame of (effect as KeyframeEffect).getKeyframes())
    for (const property of Object.keys(frame))
      if (!TIMING.has(property)) {
        const name = cssNameOf(property);
        values[name] = style.getPropertyValue(name);
      }
  return values;
}

/**
 * Holds a pseudo-element at `values`, by their CSS names, until the motion returned is cancelled: a
 * pseudo-element takes no inline value.
 */
export function holdUnder(
  element: Element,
  pseudoElement: string,
  values: Readonly<Record<string, string>>,
): Animation {
  const still = Object.fromEntries(
    Object.entries(values).map(([name, value]) => [keyframeNameOf(name), value]),
  );
  const held = animate(element, [still, still], { pseudoElement, duration: 1, fill: "both" });
  held.pause();
  return held;
}

/**
 * Makes a leaving start from `values`, by their CSS names, as its first keyframe. It is how a
 * pseudo-element's leaving starts from what it showed: a pseudo-element takes no inline value.
 *
 * A value the leaving does not move stands still through all of it. The first view's glass arrives
 * by its opacity and leaves by its tint and blur, so a leaving that took only what it moves showed
 * the glass whole in one frame, whatever share of it had shown (Orin, pli_ee0ea40b).
 */
export function leaveFrom(leaving: Animation, values: Readonly<Record<string, string>>): void {
  const effect = leaving.effect;
  if (effect === null || !("setKeyframes" in effect)) return;
  const keyframes = effect as KeyframeEffect;
  const [first, ...rest] = keyframes.getKeyframes();
  const start = Object.entries(first ?? {}).map(([property, value]) => [
    property,
    values[cssNameOf(property)] ?? value,
  ]);
  const moved = new Set(Object.keys(first ?? {}).map(cssNameOf));
  const still = Object.fromEntries(
    Object.entries(values)
      .filter(([name]) => !moved.has(name))
      .map(([name, value]) => [keyframeNameOf(name), value]),
  );
  keyframes.setKeyframes(
    [Object.fromEntries(start), ...rest].map((frame) => ({ ...still, ...frame })) as Keyframe[],
  );
}

/**
 * Starts an element's leaving again from the values on screen, when new content arrives in its
 * place (ADE motion, rule 3): every layer of the place then runs on the arrival's clock, so the
 * opacities of what leaves and what arrives sum to one in every frame. A fade that runs backward
 * belongs to content that came back, which turns on its own. A view's copy passes every motion it
 * still runs, its glass closing included: a copy left on its own clock ended first, and the place
 * showed 0.84 of a view as views changed 48 ms apart (pli_ea6b0b25).
 */
export function restartLeaving(
  element: HTMLElement,
  fades = fadesOf(element).filter((fade) => fade.playbackRate > 0 && movesOpacity(fade)),
): void {
  // Every value is read before any is written, since a write moves what the next would read.
  const onScreen = fades.map((fade) => [fade, targetOf(fade), valuesOnScreen(fade)] as const);
  for (const [fade, target, values] of onScreen)
    if (pseudoOf(fade) !== null) leaveFrom(fade, values);
    else if (target !== null) hold(element, target, values);
  for (const fade of fades) {
    fade.currentTime = 0;
    startOnItsFrame(fade);
  }
}

/**
 * Turns content that comes back while it leaves around on a new clock (ADE motion, rule 3): it
 * ends its leaving and fades in from the opacity on screen over the whole of `enter`, as the
 * content it replaces leaves over the same time. Returns the fade, or nothing when it is whole.
 *
 * The fade names its whole end instead of ending at the value beneath it, as a list row's return
 * (`fadeItem`) does. Ending its leaving mark starts the content's own CSS arrival again beneath the
 * fade, such as an image's `lervo-appear`, and an end taken from beneath followed that arrival up
 * from nothing: an image moved back to while it left showed 0.88 of an image at 48 ms (#1548).
 */
export function turnAround(element: HTMLElement): Animation | null {
  const opacity = Number(getComputedStyle(element).opacity);
  unmarkLeaving(element);
  if (opacity >= 1 || reducedMotion() || typeof element.animate !== "function") return null;
  return startMotion(element, [{ opacity }, { opacity: 1 }], {
    duration: motion.enterMs,
    easing: motion.fadeEasing,
  });
}

/** Ends an element's leaving mark, and gives back the inline values its leaving held. */
export function unmarkLeaving(element: HTMLElement): void {
  element.removeAttribute("data-leaving");
  for (const [target, held] of frozen.get(element) ?? [])
    for (const [name, { own }] of held)
      if (own === "") target.style.removeProperty(name);
      else target.style.setProperty(name, own);
  frozen.delete(element);
}

/**
 * Fades in from where it was each part of an element whose leaving ran backward to its start: an
 * arrival that was cut off reached only part of its opacity, which its leaving started from.
 */
export function fadeOnFromFrozen(element: HTMLElement): void {
  const values = [...(frozen.get(element) ?? [])].flatMap(([target, held]) => {
    const opacity = held.get("opacity");
    return opacity === undefined ? [] : [[target, Number(opacity.value)] as const];
  });
  unmarkLeaving(element);
  if (reducedMotion()) return;
  for (const [target, opacity] of values)
    startMotion(target, [{ opacity }, { opacity: 1 }], {
      duration: motion.enterMs * (1 - opacity),
      easing: motion.fadeEasing,
    });
}
