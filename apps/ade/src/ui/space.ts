import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";

import { motion } from "../design/generated/motion";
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

/** An element's size on an axis, as laid out now, including a running animation's value. */
export function sizeOf(element: Element, axis: SpaceAxis): number {
  const box = element.getBoundingClientRect();
  return axis === "block" ? box.height : box.width;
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

/** Each element's latest move, which alone ends the clipping when it is cancelled. */
const latestMove = new WeakMap<HTMLElement, Animation>();

/**
 * Moves an element's space from one size to another on the fade easing, so the content around it
 * slides instead of jumping (ADE motion, "Space"). What overflows the moving space along its axis
 * is clipped only while it moves. `hold` keeps the last size until the caller cancels the
 * animation, as a place whose old content still lays out at its full size needs; otherwise the
 * element returns to its natural size when the motion ends. An element that opens or closes moves its margins with its
 * size, so they never jump when it mounts or unmounts. Nothing moves under reduced motion, without
 * the Web Animations API, or when the sizes match.
 */
export function moveSpace(
  element: HTMLElement,
  move: {
    axis: SpaceAxis;
    from: number;
    to: number;
    duration: number;
    hold: boolean;
    margins?: { from: Margins; to: Margins };
  },
): Animation | null {
  if (reducedMotion() || typeof element.animate !== "function") return null;
  if (Math.abs(move.from - move.to) < 0.5) return null;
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
  element.style.setProperty(clipped, "clip");
  const animation = element.animate(
    [frame(move.from, move.margins?.from), frame(move.to, move.margins?.to)],
    { duration: move.duration, easing: motion.fadeEasing, fill: "forwards" },
  );
  latestMove.set(element, animation);
  // A cancelled move reports it later, after the move that replaced it has begun: only the
  // element's latest move ends the clipping, so the content never shows outside a space that
  // still moves, as a mark that came back did outside its row's working ring (2026-11-30).
  animation.addEventListener("cancel", () => {
    if (latestMove.get(element) === animation) element.style.removeProperty(clipped);
  });
  animation.addEventListener("finish", () => {
    if (!move.hold) animation.cancel();
  });
  return animation;
}

/**
 * Fades an item that came back while it was leaving in from the strength its leaving fade had
 * reached, so it turns around where it is instead of showing whole in one frame (ADE motion,
 * principle 6). The fade ran with the closing move, over the same duration on the same easing, so
 * the move's progress is how much of the item had faded: 1 once the move holds its end. Nothing
 * fades without a closing move, as under reduced motion, where no fade ran.
 */
export function returnFade(element: HTMLElement, closing: Pick<Animation, "effect"> | null): void {
  const faded = closing?.effect?.getComputedTiming().progress;
  if (faded == null) return;
  element.animate([{ opacity: 1 - faded }, { opacity: 1 }], {
    duration: motion.enterMs,
    easing: motion.fadeEasing,
  });
}

/**
 * The space of one list item that arrives while the person watches or leaves the list: it opens
 * from nothing when the item mounts as an arrival and closes to nothing when it starts leaving,
 * with the item's own fade (ADE motion, "Space"). An item that comes back while it leaves opens
 * again from the size it had closed to and fades back in from where its fade was. Its closed space
 * was held until the item unmounted, so one that came back kept no width or height for as long as
 * it stayed: a working agent's mark left its row's ring around the marks beside it, and a quick
 * fold and unfold left the sub-conversations' rows shut (owner, 2026-11-30).
 */
export function useItemSpace<T extends HTMLElement>(
  arrived: boolean,
  leaving: boolean,
  /** The axis the item's space takes: `block` in a column, `inline` in a row such as a tray. */
  axis: SpaceAxis = "block",
): RefObject<T | null> {
  const element = useRef<T>(null);
  const animation = useRef<Animation | null>(null);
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
    const margins = arriving ? NO_MARGINS : marginsOf(item, axis);
    if (!leaving) returnFade(item, animation.current);
    animation.current?.cancel();
    // With the closing move cancelled, an item that came back lays out at the size it opens to.
    animation.current = moveSpace(item, {
      axis,
      from,
      to: leaving ? 0 : sizeOf(item, axis),
      duration: leaving ? motion.leaveMs : motion.enterMs,
      hold: leaving,
      margins: { from: margins, to: leaving ? NO_MARGINS : marginsOf(item, axis) },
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

/**
 * Moves an element's height when its own content changes it in place, like a disclosure, instead
 * of letting it jump (owner rule: space that comes or goes collapses and expands like a disclosure).
 * That includes a change in the middle of another motion, such as a count whose place opens and
 * pushes an action to a second row. A change in the middle of a move continues from the height on
 * screen. A change that comes with a new width, such as the window narrowing, takes effect at once,
 * and nothing moves under reduced motion (`moveSpace`). Returns the ref for the element.
 */
export function useResizeSpace<T extends HTMLElement>(): RefObject<T | null> {
  const element = useRef<T>(null);
  const last = useRef<{ width: number; height: number } | null>(null);
  const animation = useRef<Animation | null>(null);
  // Moves from the last height to the one laid out now; `widened` takes it at once instead.
  const follow = useCallback((node: T, widened: boolean) => {
    const running = animation.current?.playState === "running";
    const from = running ? sizeOf(node, "block") : (last.current?.height ?? null);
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
      if (animation.current?.playState === "running") return;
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
