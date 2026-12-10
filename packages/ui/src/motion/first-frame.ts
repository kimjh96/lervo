import { reducedMotion } from "./reduced-motion";

/**
 * Every motion starts on the frame that first shows it (ADE motion, "Coming and going"). WebKit
 * starts an animation that a task begins at the time that task began, not at the frame the task
 * ends in: a conversation opened in a 53 ms task showed its arrival at 0.17 in its first frame and
 * reached whole in 3 frames instead of about 12. The task is longest just after the window comes
 * back, so a fade played whole the first time and skipped from the second open on (pli_09b363d8).
 * Both kinds of motion start again on their first frame here: a stylesheet's, as it starts, and a
 * script's, on the next frame.
 */

/** The page whose stylesheet motions start on their first frame. */
export type MotionPage = Pick<Document, "addEventListener" | "removeEventListener">;

/** What a stylesheet's motion names, to find its animation from its start event. */
const nameOf = (animation: Animation): string | undefined =>
  "animationName" in animation
    ? String(animation.animationName)
    : "transitionProperty" in animation
      ? String(animation.transitionProperty)
      : undefined;

/**
 * Moves a running motion back by the time it ran before its first frame: its own time minus its
 * delay, which it reaches as it starts. A loop has no start a person sees, so it keeps its time.
 */
function startNow(animation: Animation): void {
  const effect = animation.effect;
  if (effect === null || animation.playState !== "running") return;
  const timing = effect.getComputedTiming();
  if (timing.iterations === Infinity || typeof timing.localTime !== "number") return;
  const late = timing.localTime - Math.max(Number(effect.getTiming().delay ?? 0), 0);
  if (late > 0 && typeof animation.currentTime === "number") animation.currentTime -= late;
}

/**
 * Starts each of the page's stylesheet animations and transitions on the frame that first shows
 * it. A start event comes in the rendering update that first draws its motion, before the frame is
 * painted. Returns the unbind function.
 */
export function startMotionsOnTheirFrame(page: MotionPage): () => void {
  const started = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const name =
      "animationName" in event
        ? String(event.animationName)
        : "propertyName" in event
          ? String(event.propertyName)
          : undefined;
    const pseudo =
      "pseudoElement" in event && event.pseudoElement !== "" ? event.pseudoElement : null;
    for (const animation of target.getAnimations({ subtree: true })) {
      const effect = animation.effect as KeyframeEffect | null;
      if (effect?.target !== target || (effect.pseudoElement ?? null) !== pseudo) continue;
      if (nameOf(animation) === name) startNow(animation);
    }
  };
  page.addEventListener("animationstart", started, true);
  page.addEventListener("transitionstart", started, true);
  return () => {
    page.removeEventListener("animationstart", started, true);
    page.removeEventListener("transitionstart", started, true);
  };
}

/**
 * Starts a script's motion again from `at` on the next frame, which is the first that shows it
 * when the motion began in a task. A motion that ended, paused, or turned by then keeps its time.
 */
export function startOnItsFrame(animation: Animation, at = 0): void {
  const view = (animation.effect as KeyframeEffect | null)?.target?.ownerDocument.defaultView;
  view?.requestAnimationFrame(() => {
    if (animation.playState === "running" && animation.playbackRate > 0) animation.currentTime = at;
  });
}

/**
 * Starts a script's motion on an element, as `element.animate` does, on the frame that first shows
 * it. Under reduced motion it ends at once, so no script motion moves (ADE motion, principle 9).
 */
export function startMotion(
  element: Element,
  keyframes: Keyframe[] | PropertyIndexedKeyframes,
  options: KeyframeAnimationOptions,
): Animation {
  const animation = element.animate(
    keyframes,
    reducedMotion() ? { ...options, duration: 0 } : options,
  );
  startOnItsFrame(animation);
  return animation;
}
