// How a crossing plays on the status line's elements (ADE motion, "Working status"): it reads every
// place's width and every words' and separator's opacity on screen, then moves each from there to
// where the change puts it, on one clock that ends at `enter`. `Clauses.tsx` decides when a
// crossing starts, turns, and settles; `clause-change.ts` decides what each place holds.
import { motion } from "@lervo/design-tokens";
import { reducedMotion, startMotion } from "@lervo/ui";

import type { Item, Phase, Place } from "./clause-change";

/** The elements under `root` that carry `attribute`, by its value. */
export const elementsOf = (root: ParentNode | null, attribute: string) =>
  new Map(
    [...(root?.querySelectorAll<HTMLElement>(`[${attribute}]`) ?? [])].map(
      (element) => [element.getAttribute(attribute) ?? "", element] as const,
    ),
  );

/** The key of a place's words layer: words that come back are the same layer. */
export const layerKey = (item: Item) => `${item.kind}:${item.text}`;

const opacity = (element: Element) => Number(getComputedStyle(element).opacity);

/** What one place moves, read from the screen before anything that moves it is cancelled. */
function planOf(place: Place, element: HTMLElement, candidate: HTMLElement | undefined) {
  const box = element.querySelector<HTMLElement>("[data-box]");
  if (box === null) return null;
  const shown = box.getBoundingClientRect().width;
  const words =
    place.target === null
      ? shown
      : (candidate?.querySelector("[data-words]")?.getBoundingClientRect().width ?? shown);
  const goal = place.target === null ? null : layerKey(place.target);
  const after = element.querySelector<HTMLElement>("[data-after]");
  return {
    element,
    box,
    width: {
      from: place.opens ? 0 : element.getBoundingClientRect().width,
      to: place.target === null ? 0 : (candidate?.getBoundingClientRect().width ?? 0),
    },
    words: { from: place.opens ? words : shown, to: words },
    // Its children alone: what the words themselves are drawn with may carry the same attribute, as
    // the copies of a highlight do, and a copy faded as a layer took the words that came with it.
    layers: [...box.querySelectorAll<HTMLElement>(":scope > [data-words]")].map((layer) => ({
      layer,
      from: opacity(layer),
      to: layer.dataset.words === goal ? 1 : 0,
    })),
    after:
      after === null || place.after === null
        ? null
        : { element: after, from: opacity(after), to: place.after.to },
  };
}

/**
 * Reads where every place and words of `phase` show under `root`, calls `cancel` once everything is
 * read, and starts the moves to the change. Every place and words box is held at its width, even
 * one that does not move, so the next turn reads the width on screen and not the width of what it
 * then holds.
 */
export function playCrossing(
  root: HTMLElement,
  phase: Extract<Phase, { kind: "crossing" }>,
  cancel: () => void,
): Animation[] {
  const places = elementsOf(root, "data-place");
  const measured = elementsOf(root.querySelector("[data-measure]"), "data-candidate");
  const plans = phase.places.flatMap((place) => {
    const element = places.get(place.key);
    const plan =
      element === undefined ? null : planOf(place, element, measured.get(place.target?.key ?? ""));
    return plan === null ? [] : [plan];
  });
  cancel();
  // Under reduced motion a crossing ends at once (principle 9), as one that reduced motion met
  // after it started: script reads the token's full time, which reduced motion does not shorten.
  const timing = {
    duration: reducedMotion() ? 0 : motion.enterMs,
    easing: motion.fadeEasing,
    fill: "forwards",
  } as const;
  const fade = (element: Element, from: number, to: number) =>
    startMotion(element, [{ opacity: from }, { opacity: to }], timing);
  return plans.flatMap((plan) => [
    startMotion(
      plan.element,
      [{ width: `${plan.width.from}px` }, { width: `${plan.width.to}px` }],
      timing,
    ),
    startMotion(
      plan.box,
      [{ width: `${plan.words.from}px` }, { width: `${plan.words.to}px` }],
      timing,
    ),
    ...plan.layers.map(({ layer, from, to }) => fade(layer, from, to)),
    ...(plan.after === null ? [] : [fade(plan.after.element, plan.after.from, plan.after.to)]),
  ]);
}

/** Whether words `item` in the place `key` show below `below` under `root`. */
export function fadedBelow(root: ParentNode | null, key: string, item: Item, below: number) {
  const layer = elementsOf(root, "data-place")
    .get(key)
    ?.querySelector(`[data-words="${CSS.escape(layerKey(item))}"]`);
  return layer != null && opacity(layer) < below;
}
