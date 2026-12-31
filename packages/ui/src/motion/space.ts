import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { motion } from "@lervo/design-tokens";

import { onContentResize } from "./content-growth";
import { animate } from "./ended";
import { onItsWay, startMotion } from "./first-frame";
import { fadeItem } from "./item-fade";
import { markLeaving, unmarkLeaving } from "./leaving";
import { reducedMotion } from "./reduced-motion";

/** Which size of an element its space is: its height, or its width inside a line of controls. */
export type SpaceAxis = "block" | "inline";

/** What a change of a place's layers does to its space (ADE motion, "Space"). */
export type SpaceStep = "open" | "close" | "resize" | "settle" | "none";

interface Layers {
  readonly current: string | null;
  readonly leaving: readonly string[];
}

/** A place's layers written as `key+` for the shown one and `key-` for each leaving one. */
export function layersOf(structure: string): Layers {
  const entries = structure.split(" ").filter((entry) => entry.length > 0);
  return {
    current: entries.find((entry) => entry.endsWith("+"))?.slice(0, -1) ?? null,
    leaving: entries.filter((entry) => entry.endsWith("-")).map((entry) => entry.slice(0, -1)),
  };
}

/**
 * How the space moves when a place's layers change: it opens when content arrives in an empty
 * place, closes when the last content leaves, resizes when new content replaces the old, and
 * settles once the old content is gone.
 */
export function spaceStep(previous: string, next: string): SpaceStep {
  const before = layersOf(previous);
  const after = layersOf(next);
  if (after.current === null)
    return before.current !== null && after.leaving.length > 0 ? "close" : "none";
  if (before.current === null && before.leaving.length === 0) return "open";
  if (before.current !== after.current) return "resize";
  return before.leaving.length > 0 && after.leaving.length === 0 ? "settle" : "none";
}

/** The edges beside an element's content on an axis, which a content box leaves out of its size. */
const EDGES = {
  block: ["paddingTop", "paddingBottom", "borderTopWidth", "borderBottomWidth"],
  inline: ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"],
} as const;

/**
 * An element's size on an axis, as laid out now, including a running animation's value, but not the
 * scale it is drawn at. A space takes the laid-out size: read as drawn, a reply field in a view that
 * still rose from 0.98 was 45.08 px instead of 46, and moved to its own height for nothing
 * (pli_3802d98e). An element without a laid-out size of its own, such as one inside a line of text,
 * has only the one it is drawn at.
 */
export function sizeOf(element: Element, axis: SpaceAxis): number {
  const box = element.getBoundingClientRect();
  const drawn = axis === "block" ? box.height : box.width;
  // An element that is not displayed still answers with the size its styles ask for.
  if (drawn === 0) return 0;
  const style = getComputedStyle(element);
  const size = Number.parseFloat(axis === "block" ? style.height : style.width);
  if (Number.isNaN(size)) return drawn;
  if (style.boxSizing === "border-box") return size;
  return EDGES[axis].reduce((sum, edge) => sum + (Number.parseFloat(style[edge]) || 0), size);
}

type Margins = readonly [number, number];

/** An element's margins on an axis, start then end, as laid out now. */
export function marginsOf(element: Element, axis: SpaceAxis): Margins {
  const style = getComputedStyle(element);
  return axis === "block"
    ? [Number.parseFloat(style.marginBlockStart) || 0, Number.parseFloat(style.marginBlockEnd) || 0]
    : [
        Number.parseFloat(style.marginInlineStart) || 0,
        Number.parseFloat(style.marginInlineEnd) || 0,
      ];
}

const NO_MARGINS: Margins = [0, 0];

/** Whether an element takes a place in its parent's flow, so the parent's gap stands beside it. */
function laidOut(element: Element): boolean {
  const style = getComputedStyle(element);
  return style.display !== "none" && style.position !== "absolute" && style.position !== "fixed";
}

/**
 * The margins of a closed place: minus the gap its parent's flex or grid layout puts beside it, so
 * a gap that comes and goes with a child opens and closes with the child's space instead of
 * jumping in the frame where the child joins or leaves (ADE motion, rule 4). The gap stands before
 * the place when an item lays out before it, and otherwise after it.
 */
export function closedMargins(element: Element, axis: SpaceAxis): Margins {
  const parent = element.parentElement;
  if (parent === null) return NO_MARGINS;
  const style = getComputedStyle(parent);
  const flex = style.display.endsWith("flex");
  if (flex && style.flexDirection.startsWith("row") !== (axis === "inline")) return NO_MARGINS;
  // A grid's rows stand in a column, as a block place's space moves.
  if (!flex && !(style.display.endsWith("grid") && axis === "block")) return NO_MARGINS;
  const gap = Number.parseFloat(axis === "inline" ? style.columnGap : style.rowGap) || 0;
  if (gap === 0) return NO_MARGINS;
  const siblings = [...parent.children].filter((child) => child === element || laidOut(child));
  const index = siblings.indexOf(element);
  if (index > 0) return [-gap, 0];
  return index >= 0 && index < siblings.length - 1 ? [0, -gap] : NO_MARGINS;
}

/** Each element's latest move, which alone ends the clipping when it is cancelled. */
const latestMove = new WeakMap<Element, Animation>();

/** Whether an element's space still opens, closes, or resizes, so its size now is not the one it keeps. */
export const movesItsSpace = (element: Element): boolean => onItsWay(latestMove.get(element));

/**
 * Moves an element's space from one size to another on the fade easing, so the content around it
 * slides instead of jumping (ADE motion, "Space"). What overflows the moving space along its axis
 * is clipped only while it moves. `hold` keeps the last size until the caller cancels the
 * animation, as a place whose old content still lays out at its full size needs; otherwise the
 * element returns to its natural size when the motion ends. `grows` is for a space that opens and
 * goes on to what its content grows to meanwhile, from the size on screen (`growsWith`). An element
 * that opens or closes moves its margins with its size, so they never jump when it mounts or
 * unmounts. `keeps` names what it holds along a line: each keeps the width it has now until the move
 * ends, so words that shorten to their room are uncovered whole instead of being cut anew in every
 * frame. Nothing moves under reduced motion, without the Web Animations API, or when the sizes match,
 * unless the space must be held at that size.
 */
export function moveSpace(
  element: HTMLElement,
  move: {
    axis: SpaceAxis;
    from: number;
    to: number;
    duration: number;
    hold: boolean;
    grows?: boolean;
    keeps?: readonly HTMLElement[];
    margins?: { from: Margins; to: Margins };
  },
): Animation | null {
  if (reducedMotion() || typeof element.animate !== "function") return null;
  const same = (one: number, other: number) => Math.abs(one - other) < 0.5;
  // Old content that still lays out would spread to its full size with nothing to hold the space.
  const spreads = () => move.hold && !same(sizeOf(element, move.axis), move.to);
  if (same(move.from, move.to) && !spreads()) return null;
  const block = move.axis === "block";
  const frame = (size: number, margins: Margins | undefined) => ({
    [block ? "height" : "width"]: `${size}px`,
    ...(margins === undefined
      ? {}
      : {
          [block ? "marginBlockStart" : "marginInlineStart"]: `${margins[0]}px`,
          [block ? "marginBlockEnd" : "marginInlineEnd"]: `${margins[1]}px`,
        }),
  });
  // Only the moving axis clips, so what paints outside the content across it, such as a working
  // mark's ring, stays whole while an inline place closes.
  const clipped = block ? "overflow-y" : "overflow-x";
  const kept = move.keeps?.map((held) => [held, sizeOf(held, move.axis)] as const) ?? [];
  element.style.setProperty(clipped, "clip");
  for (const [held, size] of kept) held.style.setProperty("min-width", `${size}px`);
  const ends = [frame(move.from, move.margins?.from), frame(move.to, move.margins?.to)];
  const animation = startMotion(element, ends, {
    duration: move.duration,
    easing: motion.fadeEasing,
    fill: "forwards",
  });
  latestMove.set(element, animation);
  if (move.grows === true) growsWith(element, animation, move, frame);
  // A cancelled move reports it later, after the move that replaced it has begun: only the
  // element's latest move ends the clipping, so the content never shows outside a space that
  // still moves, as a mark that came back did outside its row's working ring (2026-11-30).
  animation.addEventListener("cancel", () => {
    if (latestMove.get(element) !== animation) return;
    element.style.removeProperty(clipped);
    for (const [held] of kept) held.style.removeProperty("min-width");
  });
  animation.addEventListener("finish", () => {
    if (!move.hold) animation.cancel();
  });
  return animation;
}

/**
 * Takes an opening space on to what its content grows to while it opens: from the size on screen, over
 * the time the opening has left, so it ends when it would have. An opening that kept its first target
 * showed all of the growth in the frame it ended, 132 px (pli_8f19fa2d). One that added the growth to
 * both its ends showed it all in the next frame instead, 55 px for a reply whose lines came in its
 * first moments (pli_e47fb490).
 */
function growsWith(
  element: HTMLElement,
  animation: Animation,
  move: { axis: SpaceAxis; to: number; duration: number; margins?: { to: Margins } },
  frame: (size: number, margins: Margins | undefined) => Keyframe,
): void {
  let to = move.to;
  onContentResize(element, animation, () => {
    const effect = animation.effect as KeyframeEffect;
    const running = effect.getKeyframes();
    const stands = frame(sizeOf(element, move.axis), move.margins && marginsOf(element, move.axis));
    // Without its keyframes the element lays out at the size its content has now.
    effect.setKeyframes([]);
    const natural = sizeOf(element, move.axis);
    if (natural === to) return effect.setKeyframes(running);
    to = natural;
    // Offsets count along the move's own easing, so the way that is left goes on along the same curve.
    const gone = effect.getComputedTiming().progress ?? 0;
    effect.setKeyframes([stands, { ...stands, offset: gone }, frame(to, move.margins?.to)]);
  });
}

/**
 * Holds an element's space at a size, until the caller cancels the hold, so a place whose new
 * content has no size yet keeps the old size instead of closing (ADE motion, rule 5). What overflows
 * along the axis is clipped while it holds. Nothing holds under reduced motion or without the Web
 * Animations API.
 */
export function holdSpace(element: HTMLElement, axis: SpaceAxis, size: number): Animation | null {
  if (reducedMotion() || typeof element.animate !== "function") return null;
  const property = axis === "block" ? "height" : "width";
  const clipped = axis === "block" ? "overflow-y" : "overflow-x";
  element.style.setProperty(clipped, "clip");
  const hold = animate(element, [{ [property]: `${size}px` }, { [property]: `${size}px` }], {
    duration: 1,
    fill: "forwards",
  });
  latestMove.set(element, hold);
  hold.addEventListener("cancel", () => {
    if (latestMove.get(element) === hold) element.style.removeProperty(clipped);
  });
  return hold;
}

/**
 * The space and the fade of one list item that arrives while the person watches or leaves the
 * list: it opens from nothing and fades in when the item mounts as an arrival, and fades out and
 * closes to nothing when it starts leaving, both on one clock (ADE motion, "Space"), so no list's
 * stylesheet writes the fade again. Its opening space is its movement, so it fades without the rise
 * of a message. It marks the item `data-leaving` itself, from the opacity on screen, so an item
 * must not render the mark (rule 3). An item that comes back while it leaves opens again from the
 * size it had closed to and fades back in from where its fade was.
 * Its closed space was held until the item unmounted, so one that came back kept no width or
 * height for as long as it stayed: a working agent's mark left its row's ring around the marks
 * beside it, and a quick fold and unfold left the sub-conversations' rows shut (owner,
 * 2026-11-30). The gap its parent puts beside it opens and closes with it (`closedMargins`).
 */
export function useItemSpace<T extends HTMLElement>(
  arrived: boolean,
  leaving: boolean,
  /** The axis the item's space takes: `block` in a column, `inline` in a row such as a tray. */
  axis: SpaceAxis = "block",
): RefObject<T | null> {
  const element = useRef<T>(null);
  const animation = useRef<Animation | null>(null);
  const fade = useRef<Animation | null>(null);
  // Whether the item's space is open: null until an item that mounts as an arrival has opened it.
  // Only such an item opens; one that was already listed stays still.
  const open = useRef<boolean | null>(arrived ? null : true);
  useLayoutEffect(() => {
    const item = element.current;
    const was = open.current;
    if (item === null || was === !leaving) return;
    open.current = !leaving;
    // An arrival opens from nothing. Any later move reads the size and margins while the running
    // move still applies, so it continues from where that one is.
    const arriving = was === null && !leaving;
    const from = arriving ? 0 : sizeOf(item, axis);
    const closed = closedMargins(item, axis);
    const margins = arriving ? closed : marginsOf(item, axis);
    // The opacity on screen, read while the running fade still applies: a leaving or a return
    // starts from it, so a cut-off fade never flashes whole (rule 3).
    const shown = Number(getComputedStyle(item).opacity);
    if (leaving) markLeaving(item);
    else if (item.hasAttribute("data-leaving")) unmarkLeaving(item);
    fade.current?.cancel();
    fade.current = fadeItem(item, arriving ? "arrive" : leaving ? "leave" : "return", shown);
    animation.current?.cancel();
    // With the closing move cancelled, an item that came back lays out at the size it opens to.
    animation.current = moveSpace(item, {
      axis,
      from,
      to: leaving ? 0 : sizeOf(item, axis),
      duration: leaving ? motion.leaveMs : motion.enterMs,
      hold: leaving,
      grows: !leaving,
      margins: { from: margins, to: leaving ? closed : marginsOf(item, axis) },
    });
  }, [leaving, axis]);
  return element;
}

/**
 * The move of a place whose own content changed its height while it stays shown, such as a line
 * whose action wraps to a second row, or null when nothing moves: there was no earlier height, or
 * the height did not change. It resizes over `leave`, as every resize of a space does (ADE motion,
 * "Space").
 */
export function resizeMove(
  from: number | null,
  to: number,
): { axis: "block"; from: number; to: number; duration: number; hold: false } | null {
  if (from === null || Math.abs(from - to) < 0.5) return null;
  return { axis: "block", from, to, duration: motion.leaveMs, hold: false };
}

/** The height an element lays out at without its running move. */
function heightWithout(element: Element, move: Animation): number {
  const effect = move.effect as KeyframeEffect;
  const frames = effect.getKeyframes();
  effect.setKeyframes([]);
  const height = sizeOf(element, "block");
  effect.setKeyframes(frames as unknown as Keyframe[]);
  return height;
}

/**
 * Moves an element's height when its own content changes it in place, like a disclosure, instead
 * of letting it jump (owner rule: space that comes or goes collapses and expands like a disclosure).
 * That includes a change in the middle of another motion, such as a count whose place opens and
 * pushes an action to a second row. A change in the middle of a move continues from the height on
 * screen, and a render that leaves the height the move goes to leaves the move alone: begun again at
 * each letter typed, a reply's new line took up to 1.4 s to get its space (Orin, pli_a9279f20). A
 * change that comes with a new width, such as the window narrowing, takes effect at once,
 * and nothing moves under reduced motion (`moveSpace`). Returns the ref for the element.
 */
export function useResizeSpace<T extends HTMLElement>(): RefObject<T | null> {
  const element = useRef<T>(null);
  const last = useRef<{ width: number; height: number } | null>(null);
  const animation = useRef<Animation | null>(null);
  // Moves from the last height to the one laid out now; `widened` takes it at once instead.
  const follow = useCallback((node: T, widened: boolean) => {
    const running = onItsWay(animation.current) ? animation.current : null;
    const goesTo = last.current?.height ?? null;
    if (running !== null && !widened && resizeMove(goesTo, heightWithout(node, running)) === null)
      return;
    const from = running === null ? goesTo : sizeOf(node, "block");
    animation.current?.cancel();
    const to = sizeOf(node, "block");
    last.current = { width: sizeOf(node, "inline"), height: to };
    const move = widened ? null : resizeMove(from, to);
    animation.current = move === null ? null : moveSpace(node, move);
  }, []);
  // A render that changes the height moves it before the frame paints.
  useLayoutEffect(() => {
    const node = element.current;
    if (node !== null) follow(node, false);
  });
  // A change no render made, during another motion or with a new width, follows the layout. The
  // element is not observed while a move this callback starts runs: the move changes its size
  // during the callback, which would end the observer's delivery with an undelivered loop. It is
  // observed again on the frame after the move, which reports any size it reached meanwhile.
  useEffect(() => {
    const node = element.current;
    if (node === null || typeof ResizeObserver !== "function") return;
    let live = true;
    const resume = () =>
      requestAnimationFrame(() => {
        if (live) observer.observe(node);
      });
    const observer = new ResizeObserver(() => {
      // The element's own move changes its height every frame; the move's end settles it.
      if (onItsWay(animation.current)) return;
      const width = sizeOf(node, "inline");
      const height = sizeOf(node, "block");
      const before = last.current;
      if (before !== null && Math.abs(before.height - height) < 0.5) {
        last.current = { width, height };
        return;
      }
      observer.unobserve(node);
      follow(node, before !== null && Math.abs(before.width - width) >= 0.5);
      const move = animation.current;
      if (move === null) resume();
      else {
        // A move that finishes is cancelled too (`moveSpace`), so only the first end resumes.
        let ended = false;
        const end = () => {
          if (ended) return;
          ended = true;
          resume();
        };
        move.addEventListener("finish", end, { once: true });
        move.addEventListener("cancel", end, { once: true });
      }
    });
    observer.observe(node);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [follow]);
  return element;
}
