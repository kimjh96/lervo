import { animate, letGoOfEnded, motionsOf, rememberMotions } from "./ended";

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

/** The motions held here for their first frame. */
const forFrame = new WeakSet<Animation>();

/**
 * Holds a motion at its own time until the next frame, which is the first that shows it, and runs
 * it from that time on that frame. A motion that ended, turned, or started again by then is left
 * as it is.
 */
export function startOnItsFrame(animation: Animation): void {
  const view = (animation.effect as KeyframeEffect | null)?.target?.ownerDocument.defaultView;
  if (view === null || view === undefined || !hasStart(animation)) return;
  animation.startTime = null;
  forFrame.add(animation);
  view.requestAnimationFrame(() => {
    if (!forFrame.delete(animation)) return;
    const now = animation.timeline?.currentTime;
    const at = animation.currentTime;
    const held = animation.playState === "paused" && animation.startTime === null;
    if (!held || animation.pending || typeof now !== "number" || typeof at !== "number") return;
    animation.startTime = now - at / animation.playbackRate;
  });
}

/**
 * Stops a motion where it is until `startOnItsFrame` starts it again. It takes the start time away, as
 * that hold does, which acts at once. `pause` ends in a later frame, and WebKit put a leaving at 167
 * ms back to 4 ms there, so a view almost gone stood whole again (Orin, pli_9d1e4a6b). A motion that
 * still waited for its first frame no longer starts on it.
 */
export function holdStill(animation: Animation): void {
  forFrame.delete(animation);
  animation.startTime = null;
}

/** The two motions of the light over words, or over an image, in progress (`motion.css`). */
const SWEEPS: ReadonlySet<string> = new Set(["lervo-sweep", "lervo-sweep-still"]);

/**
 * Puts a sweep where the page's clock says it is, instead of at its start. A line whose words change
 * draws them in new elements, whose light started over: it left the words it lay on in one frame as
 * the change began, and again as it ended (pli_c02f6edd). On one clock the light goes on across
 * them, and every light on the page stands at the same part of its way.
 */
function goOnWithThePage(sweep: Animation): void {
  const now = sweep.timeline?.currentTime;
  const period = Number(sweep.effect?.getComputedTiming().duration);
  if (typeof now === "number" && period > 0) sweep.startTime = now - (now % period);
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
 * it, before the frame is painted. A sweep, which has no first frame, goes on with the page's clock
 * instead, also when a window that was hidden plays it again. A motion that is over is let go at the
 * next change (`ended.ts`). Returns the unbind function.
 */
export function startMotionsOnTheirFrame(page: Document): () => void {
  const forget = rememberMotions(page);
  const changed = () => {
    for (const animation of motionsOf(page)) {
      const waits = animation.pending && animation.startTime === null;
      if (!waits || animation.playState !== "running") continue;
      if (SWEEPS.has(nameOf(animation) ?? "")) goOnWithThePage(animation);
      else startOnItsFrame(animation);
    }
    letGoOfEnded(page);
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
    for (const animation of motionsOf(target, { subtree: true })) {
      const effect = animation.effect as KeyframeEffect | null;
      if (effect?.target !== target || (effect.pseudoElement ?? null) !== pseudo) continue;
      if (nameOf(animation) === name) startNow(animation);
    }
  };
  const Observer = page.defaultView?.MutationObserver;
  const observer = Observer === undefined ? null : new Observer(changed);
  observer?.observe(page.documentElement, { subtree: true, childList: true, attributes: true });
  page.addEventListener("animationstart", started, true);
  page.addEventListener("transitionstart", started, true);
  return () => {
    observer?.disconnect();
    forget();
    page.removeEventListener("animationstart", started, true);
    page.removeEventListener("transitionstart", started, true);
  };
}

/**
 * Starts a script's motion on an element, as `element.animate` does, on the frame that first shows
 * it. Under reduced motion it ends at once, as every motion `animate` makes does.
 */
export function startMotion(
  element: Element,
  keyframes: Keyframe[] | PropertyIndexedKeyframes,
  options: KeyframeAnimationOptions,
): Animation {
  const animation = animate(element, keyframes, options);
  startOnItsFrame(animation);
  return animation;
}
