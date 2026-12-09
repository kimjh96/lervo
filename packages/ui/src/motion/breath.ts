import { type RefObject, useLayoutEffect, useRef } from "react";

/**
 * The shared breaths (`packages/ui/src/motion.css`): both are at their strongest at the start of
 * each breath and at their faintest halfway, so one's time is the other's phase.
 */
const BREATHS = new Set(["lervo-breathe", "lervo-breathe-opacity"]);

/** The breaths that run on `element` itself or its pseudo-elements, not on what it holds. */
function breathsOf(element: Element): CSSAnimation[] {
  return element
    .getAnimations({ subtree: true })
    .filter(
      (animation): animation is CSSAnimation =>
        animation instanceof CSSAnimation &&
        BREATHS.has(animation.animationName) &&
        animation.effect instanceof KeyframeEffect &&
        animation.effect.target === element,
    );
}

/** The transitions that run on `element` itself or its pseudo-elements. */
function transitionsOf(element: Element): Animation[] {
  return element
    .getAnimations({ subtree: true })
    .filter(
      (animation) =>
        animation instanceof CSSTransition &&
        animation.effect instanceof KeyframeEffect &&
        animation.effect.target === element,
    );
}

/**
 * Moves `element`'s breaths to the time of a breath that already runs elsewhere, if one does. A
 * breath that resumed in this same commit already counts as running while its play is pending, yet
 * its time is still where it rested, so one that has played is joined first; a pending one is
 * joined only when none has, so breaths that start together still share their phase. Taken in tree
 * order alone, two rings that started together above a breathing one took each other's resting
 * time and breathed apart from it (Bora, pli_e2774af5).
 */
function joinBreath(element: Element): void {
  const own = breathsOf(element);
  if (own.length === 0) return;
  const mine = new Set<Animation>(own);
  const running = document
    .getAnimations()
    .filter(
      (animation) =>
        !mine.has(animation) &&
        animation instanceof CSSAnimation &&
        BREATHS.has(animation.animationName) &&
        animation.playState === "running" &&
        typeof animation.currentTime === "number",
    );
  const joined = running.find((animation) => !animation.pending) ?? running[0];
  if (joined === undefined) return;
  for (const breath of own) breath.currentTime = joined.currentTime;
}

/**
 * Keeps a mark's breath on the one phase every breath on the screen shares (ADE motion, "Working
 * status"), such as a status ring or the working line's dot. A breath runs on its own clock and
 * rests where it stood while its mark is still, so a mark that started working later breathed
 * apart from one that already did by as long as it had waited (Mira, pli_673a6e24). When
 * `breathing` turns on, the breath takes up the time of one that already runs; when none does, it
 * keeps its own. A breath that starts again before its stop has settled keeps its own time too,
 * since its depth still shows it and a jump there would cut its strength; it stopped for less than
 * its settle, so it breathes off by no more than that. `breathing` is true exactly while the
 * mark's stylesheet runs its breath.
 */
export function useBreath(element: RefObject<Element | null>, breathing: boolean): void {
  // Whether the breath has stood still since its last stop settled; a mark that never breathed has.
  const settled = useRef(true);
  // Each change's own token, so only the latest stop's wait sets the flag.
  const change = useRef(0);
  useLayoutEffect(() => {
    const mark = element.current;
    // A document without Web Animations, such as a test's, runs no breath.
    if (mark === null || typeof mark.getAnimations !== "function") return;
    const token = (change.current += 1);
    if (breathing) {
      if (settled.current) joinBreath(mark);
      settled.current = false;
      return;
    }
    // The stop's transitions start as the stylesheet reads its new state, here; once each ends or
    // is cut off, the breath shows no more depth and may take up another's time.
    void Promise.allSettled(transitionsOf(mark).map((transition) => transition.finished)).then(
      () => {
        if (change.current === token) settled.current = true;
      },
    );
  }, [element, breathing]);
}
