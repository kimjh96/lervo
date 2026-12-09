import { type RefObject, useLayoutEffect, useRef } from "react";
import { motion } from "@lervo/design-tokens";

import { reducedMotion } from "./reduced-motion";

/** What an item's fade does: it arrives, it leaves, or it comes back while it leaves. */
export type ItemFade = "arrive" | "leave" | "return";

/** How far an arriving element rises, read from the `--motion-rise` token the stylesheets use. */
function riseOf(element: Element): string {
  const rise = getComputedStyle(element).getPropertyValue("--motion-rise").trim();
  return rise === "" ? "0px" : rise;
}

/**
 * Fades one item of a list on its space's clock (ADE motion, "Space"), so the list's stylesheet
 * writes no fade of its own and every list fades its rows alike. An arrival fades in from nothing
 * over `enter`, and rises `motion.rise` with `rise`. A leaving fades from the opacity on screen to
 * nothing over `leave` and holds its end until the item unmounts. A return fades from the opacity
 * on screen to whole over the whole of `enter`, the clock its space reopens on and the one content
 * that comes back in a place turns on (rule 3, `turnAround`); it once ran over the part of `enter`
 * left, so a row came back whole while its space still opened (Orin, pli_81911251). An arrival and
 * a return end at the item's own opacity, so a row its stylesheet dims stays dim. Under reduced motion only
 * a leaving runs, at once, so the item never shows whole on its way out. Returns the fade, or null
 * when nothing moves.
 */
export function fadeItem(
  element: HTMLElement,
  fade: ItemFade,
  /** The opacity on screen, which a leaving and a return start from. */
  from: number,
  rise = false,
): Animation | null {
  if (typeof element.animate !== "function") return null;
  const reduced = reducedMotion();
  const easing = motion.fadeEasing;
  if (fade === "leave")
    return element.animate([{ opacity: from }, { opacity: 0 }], {
      duration: reduced ? 0 : motion.leaveMs,
      easing,
      fill: "forwards",
    });
  if (reduced) return null;
  if (fade === "arrive")
    return element.animate(
      [{ opacity: 0, offset: 0, ...(rise ? { translate: `0 ${riseOf(element)}` } : {}) }],
      { duration: motion.enterMs, easing },
    );
  if (from >= 1) return null;
  return element.animate([{ opacity: from, offset: 0 }], { duration: motion.enterMs, easing });
}

/**
 * The fade of an item that takes no space of its own to open, such as a conversation's message,
 * which a virtual list places: it fades in and rises `motion.rise` when it mounts as an arrival or
 * becomes one while shown (ADE motion, "A message arrives live"). The rise moves `translate`, so
 * it adds to the transform that places the item instead of replacing it.
 *
 * `arrived` only starts the fade, once; a fade that has started runs to its end. The store counts
 * an arrival for a fixed time from when the item came, not from when its row first paints, so a row
 * painted late, such as while a conversation opens and its list measures, was still mid-fade when
 * `arrived` went false, and cancelling the fade then made the message jump to its place (owner,
 * 2026-12-09; pli_3b8112ba). The fade ends with the item, which is its only other way to stop.
 */
export function useItemFade<T extends HTMLElement>(arrived: boolean): RefObject<T | null> {
  const element = useRef<T>(null);
  const started = useRef(false);
  useLayoutEffect(() => {
    const item = element.current;
    if (!arrived || started.current || item === null) return;
    started.current = true;
    fadeItem(item, "arrive", 0, true);
  }, [arrived]);
  return element;
}
