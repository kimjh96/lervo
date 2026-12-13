import { reducedMotion } from "./reduced-motion";

/**
 * Every motion starts on the frame that first shows it (ADE motion, "Coming and going"). WebKit
 * starts an animation that a task begins at the time that task began, not at the frame the task
 * ends in: a conversation opened in a 53 ms task showed its arrival at 0.17 in its first frame and
 * reached whole in 3 frames instead of about 12. The task is longest just after the window comes
 * back, so a fade played whole the first time and skipped from the second open on (pli_09b363d8).
 * A task at least as long as the motion ended it before its first frame: an arrival showed
 * nothing and a leaving showed its end (pli_7dcd3003).
 *
 * So a motion a task starts is held at its own time from that task to its first frame, and runs
 * from that frame on: a script's as it is made, and a stylesheet's as the task's change to the page
 * makes it. A stylesheet motion that no change to the page started, such as a hover's, is moved
 * back as it first shows instead, which covers a task shorter than the motion.
 */

/** The page whose motions start on their first frame. */
export type MotionPage = Pick<
  Document,
  "addEventListener" | "removeEventListener" | "getAnimations" | "documentElement" | "defaultView"
>;

/** What a stylesheet's motion names, to find its animation from its start event. */
const nameOf = (animation: Animation): string | undefined =>
  "animationName" in animation
    ? String(animation.animationName)
    : "transitionProperty" in animation
      ? String(animation.transitionProperty)
      : undefined;

/** A motion with a start a person sees: it has a length and ends. A loop has no such start. */
function hasStart(animation: Animation): boolean {
  const timing = animation.effect?.getComputedTiming();
  return (
    timing !== undefined &&
    timing.iterations !== Infinity &&
    Number(timing.endTime) > 0 &&
    animation.playbackRate !== 0
  );
}

/**
 * Holds a motion at its own time until the next frame, which is the first that shows it, and runs
 * it from that time on that frame. A motion that ended, turned, or started again by then is left
 * as it is.
 */
export function startOnItsFrame(animation: Animation): void {
  const view = (animation.effect as KeyframeEffect | null)?.target?.ownerDocument.defaultView;
  if (view === null || view === undefined || !hasStart(animation)) return;
  animation.startTime = null;
  view.requestAnimationFrame(() => {
    const now = animation.timeline?.currentTime;
    const at = animation.currentTime;
    const held = animation.playState === "paused" && animation.startTime === null;
    if (!held || animation.pending || typeof now !== "number" || typeof at !== "number") return;
    animation.startTime = now - at / animation.playbackRate;
  });
}

/**
 * Whether a motion is on its way: running, or held for its first frame. A held motion reads as
 * paused, and a move that is still to show is on its way all the same.
 */
export const onItsWay = (animation: Animation | null | undefined): boolean =>
  animation?.playState === "running" || animation?.playState === "paused";

/**
 * Moves a running motion back by the time it ran before its first frame: its own time minus its
 * delay, which it reaches as it starts. A motion that ended, paused, or is held keeps its time.
 */
function startNow(animation: Animation): void {
  const effect = animation.effect;
  if (effect === null || animation.playState !== "running" || !hasStart(animation)) return;
  const local = effect.getComputedTiming().localTime;
  if (typeof local !== "number") return;
  const late = local - Math.max(Number(effect.getTiming().delay ?? 0), 0);
  if (late > 0 && typeof animation.currentTime === "number") animation.currentTime -= late;
}

/**
 * Starts each of the page's stylesheet animations and transitions on the frame that first shows
 * it. A change to the page makes its motions as the page's style is next read, so each change is
 * followed by a read that makes them and holds each one that waits to start. A motion no change
 * started is moved back by its start event, which comes in the rendering update that first draws
 * it, before the frame is painted. A motion a change held already starts on its frame, so its
 * start event moves it nowhere, even when the event comes after that frame: a page that drew its
 * frames late moved a held dot's color back 48 ms after three frames had shown it (pli_1e92b09a).
 * Returns the unbind function.
 */
export function startMotionsOnTheirFrame(page: MotionPage): () => void {
  const held = new WeakSet<Animation>();
  const changed = () => {
    for (const animation of page.getAnimations())
      if (animation.pending && animation.startTime === null && animation.playState === "running") {
        held.add(animation);
        startOnItsFrame(animation);
      }
  };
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
      if (nameOf(animation) === name && !held.has(animation)) startNow(animation);
    }
  };
  const Observer = page.defaultView?.MutationObserver;
  const observer = Observer === undefined ? null : new Observer(changed);
  observer?.observe(page.documentElement, { subtree: true, childList: true, attributes: true });
  page.addEventListener("animationstart", started, true);
  page.addEventListener("transitionstart", started, true);
  return () => {
    observer?.disconnect();
    page.removeEventListener("animationstart", started, true);
    page.removeEventListener("transitionstart", started, true);
  };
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
