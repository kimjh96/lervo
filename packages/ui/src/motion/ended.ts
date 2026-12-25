import { reducedMotion } from "./reduced-motion";

/**
 * A motion that is over is let go, with the element it moved (ADE motion, "Coming and going").
 *
 * WebKit keeps every animation a script has read for as long as it has a timeline: after it ended,
 * after it was cancelled, and after its element left the page. The animation keeps its element, and
 * the element keeps the whole tree it was taken out with. The design system reads motions to
 * start them on their frame and to hear a leaving end, so each change of conversation left the old
 * view and its leaving copy in memory for as long as the window stayed open: the installed window
 * held 102 reply fields of which it drew one (pli_2e6bc861). In the WebKit of macOS 26.5.1, which
 * draws that window, only taking the timeline away frees them. Playwright's WebKit 27.2 frees them
 * on `cancel` alone, so a check that runs there cannot tell the two apart.
 *
 * So `motionsOf` and `animate` are the only ways script reads or makes a motion: each one they
 * return is remembered here until it is over. The lint rule `lervo-ade-motion/met-motion` refuses
 * the browser's own calls elsewhere.
 */

/** The motions script met on each page that lets them go, until each is over. */
const met = new WeakMap<Document, Set<Animation>>();

/** The element an animation moves, or null when it moves none. */
const targetOf = (animation: Animation): Element | null =>
  (animation.effect as KeyframeEffect | null)?.target ?? null;

/**
 * Whether nothing on screen comes from a motion any more: it was cancelled, or it ended and holds
 * no value, or what it holds a value on left the page. A leaving that ended still holds its element
 * faded out until the element goes.
 */
function isOver(animation: Animation): boolean {
  if (animation.playState === "idle") return true;
  if (animation.playState !== "finished") return false;
  const holds = (animation.effect?.getComputedTiming().progress ?? null) !== null;
  return !holds || targetOf(animation)?.isConnected !== true;
}

/**
 * Takes an ended motion off its timeline. It is cancelled first, so whoever still holds it reads it
 * as idle; without a timeline alone it would read as running. A WebKit whose timeline cannot be
 * written loses the effect instead, which frees the element and keeps only the animation.
 */
function release(animation: Animation): void {
  animation.cancel();
  if (!Reflect.set(animation, "timeline", null)) animation.effect = null;
}

/** Remembers a motion script made or read, so the page lets it go once it is over. */
function meet(animation: Animation): void {
  const page = targetOf(animation)?.ownerDocument;
  if (page !== undefined) met.get(page)?.add(animation);
}

/** The motions of a page, or of an element, with those of what it holds when `options` say so. */
export function motionsOf(of: Document | Element, options?: GetAnimationsOptions): Animation[] {
  const motions = "documentElement" in of ? of.getAnimations() : of.getAnimations(options);
  for (const animation of motions) meet(animation);
  return motions;
}

/**
 * Makes a motion as `element.animate` does. Under reduced motion it ends at once, so no script
 * motion moves (ADE motion, principle 9). A motion a person sees goes through `startMotion`.
 */
export function animate(
  element: Element,
  keyframes: Keyframe[] | PropertyIndexedKeyframes,
  options: KeyframeAnimationOptions,
): Animation {
  const animation = element.animate(
    keyframes,
    reducedMotion() ? { ...options, duration: 0 } : options,
  );
  meet(animation);
  return animation;
}

/**
 * Lets go of each met motion of a page that is over. An ended motion goes only after its `finished`
 * promise settled, since cancelling it before that would tell whoever waits for its end that it
 * never came.
 */
export function letGoOfEnded(page: Document): void {
  const motions = met.get(page);
  if (motions === undefined) return;
  for (const animation of motions) {
    if (!isOver(animation)) continue;
    motions.delete(animation);
    if (animation.playState === "idle") {
      release(animation);
      continue;
    }
    const settled = () => {
      // Whoever waited for the end may have started it again.
      if (isOver(animation)) release(animation);
      else motions.add(animation);
    };
    void animation.finished.then(settled, settled);
  }
}

/** Starts remembering the motions of a page. Returns the function that stops it. */
export function rememberMotions(page: Document): () => void {
  met.set(page, new Set());
  return () => met.delete(page);
}
