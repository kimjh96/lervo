import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { motion } from "@lervo/design-tokens";

import {
  closedMargins,
  holdSpace,
  marginsOf,
  motionsOf,
  moveSpace,
  onItsWay,
  sizeOf,
  type SpaceAxis,
  spaceStep,
} from "../motion";

/**
 * Moves a Presence place's space with its layers (ADE motion, "Space"): it opens when content
 * arrives in an empty place, closes when the last content leaves, and resizes from the old content
 * to the new, each with the content's fade, and the gap its parent puts beside it comes and goes
 * with it (ADE motion, rule 4). New content that has no size yet, such as a wait before its words
 * show, leaves the place at the old size until it has one, instead of closing the place and
 * opening it again (rule 5; audit 9). A place that mounts with its content opens at once.
 * `structure` names the layers, `key+` for the shown one and `key-` for each leaving one. `clips` is
 * false for a floating surface, whose place opens under it. `seen` is false in a view that waits
 * unseen: what changes there takes its space at once, so nothing opens under the view's fade. Returns
 * the callback ref for the place's element, which is a `div` or a `span`.
 */
export function usePlaceSpace(
  structure: string,
  axis: SpaceAxis,
  { clips, seen }: { clips: boolean; seen: boolean },
) {
  const element = useRef<HTMLElement>(null);
  const previous = useRef<string | null>(null);
  const animation = useRef<Animation | null>(null);
  // New content that has no size yet, such as a wait before its words show: the place holds the
  // old size until the content has one, or until a wait would have shown its words.
  const awaiting = useRef<(() => void) | null>(null);
  useEffect(() => () => awaiting.current?.(), []);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = structure;
    const place = element.current;
    if (before === null || place === null) return;
    // A move belongs to the element it moved. A place that empties unmounts with its closing move
    // held, and the place that mounts when content comes back is a new element: read as still
    // moving, it opened from its own full size, so its space jumped open on every showing after
    // the first (pli_e6e01cfe).
    if (
      animation.current !== null &&
      (animation.current.effect as KeyframeEffect | null)?.target !== place
    ) {
      awaiting.current?.();
      awaiting.current = null;
      animation.current.cancel();
      animation.current = null;
    }
    const step = spaceStep(before, structure);
    if (step === "none" || !seen) return;
    // Content that waits for its size keeps the hold while the old content finishes leaving.
    if (step === "settle" && awaiting.current !== null) return;
    awaiting.current?.();
    awaiting.current = null;
    const running = onItsWay(animation.current);
    if (step === "settle") {
      // The old content is gone, so the place's natural size is the new content's.
      if (!running) animation.current?.cancel();
      else animation.current?.addEventListener("finish", () => animation.current?.cancel());
      return;
    }
    const layers = [...place.children] as HTMLElement[];
    // Content that came back keeps its leaving fade while it turns, so it is told apart by
    // `data-returning`. Read as leaving, it left the place no content to size to: the place closed
    // and held shut, as the start card's participants chip did after a project switch (owner,
    // 2026-11-29).
    const leaving = (layer: HTMLElement) =>
      layer.hasAttribute("data-leaving") && !layer.hasAttribute("data-returning");
    const shown = layers.find((layer) => !leaving(layer));
    const old = layers.filter(leaving);
    // A move that runs, or holds its end, moves on from the size and margins on screen.
    const moving = running || animation.current?.playState === "finished";
    const from = moving
      ? sizeOf(place, axis)
      : step === "open"
        ? 0
        : Math.max(0, ...old.map((layer) => sizeOf(layer, axis)));
    const current = marginsOf(place, axis);
    if (step === "resize" && shown !== undefined && sizeOf(shown, axis) < 0.5 && from >= 0.5) {
      animation.current?.cancel();
      animation.current = holdSpace(place, axis, from);
      awaiting.current = awaitSize(shown, axis, () => {
        awaiting.current = null;
        const held = sizeOf(place, axis);
        animation.current?.cancel();
        animation.current = moveSpace(place, {
          axis,
          from: held,
          to: settledSize(shown, axis),
          duration: motion.leaveMs,
          hold: [...place.children].some(
            (layer) => layer !== shown && leaving(layer as HTMLElement),
          ),
        });
      });
      return;
    }
    animation.current?.cancel();
    // Along a line, layers whose words shorten to their room keep their width while it moves.
    const keeps = axis === "inline" ? layers : [];
    const margins = marginsOf(place, axis);
    // A closed place gives back the gap its parent puts beside it too (rule 4).
    const closed = closedMargins(place, axis);
    animation.current = moveSpace(place, {
      axis,
      from,
      to: shown === undefined ? 0 : sizeOf(shown, axis),
      // Opening and closing move the place's own margins too, so they never jump, as does a
      // place that opens again while it closes.
      ...(step === "open"
        ? { margins: { from: moving ? current : closed, to: margins } }
        : shown === undefined
          ? { margins: { from: current, to: closed } }
          : moving
            ? { margins: { from: current, to: margins } }
            : {}),
      duration: step === "open" ? motion.enterMs : motion.leaveMs,
      // While old content still lays out, the place would take the larger size, so it holds the
      // new size until the old content is gone; a closing place holds until it unmounts.
      hold: shown === undefined || old.length > 0,
      // Content that grows or shrinks while its place opens takes the opening on to its new size.
      grows: step === "open",
      keeps,
      clips,
    });
  }, [structure, axis, clips, seen]);
  return useCallback((node: HTMLElement | null) => {
    element.current = node;
  }, []);
}

/**
 * Calls `sized` once a layer has a size on the axis, or once a wait would have shown its words
 * (`motion.duration.wait`), whichever comes first. Returns what stops waiting.
 */
function awaitSize(layer: Element, axis: SpaceAxis, sized: () => void): () => void {
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    stop();
    sized();
  };
  const observer =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          if (sizeOf(layer, axis) >= 0.5) finish();
        })
      : null;
  observer?.observe(layer);
  const timer = setTimeout(finish, motion.waitMs + motion.enterMs);
  const stop = () => {
    done = true;
    observer?.disconnect();
    clearTimeout(timer);
  };
  return stop;
}

const SIZES = {
  block: ["height", "marginBlockStart", "marginBlockEnd"],
  inline: ["width", "marginInlineStart", "marginInlineEnd"],
} as const;

/**
 * The size a layer settles at once the spaces moving inside it end, such as a wait's words whose
 * own place opens as they show: its size now, with each outermost moving space at the end of its
 * move instead of where it stands.
 */
function settledSize(layer: Element, axis: SpaceAxis): number {
  const moving = motionsOf(layer, { subtree: true }).filter(
    (animation) => animation.effect instanceof KeyframeEffect,
  );
  const targets = moving.map((animation) => (animation.effect as KeyframeEffect).target);
  let size = sizeOf(layer, axis);
  moving.forEach((animation, index) => {
    const target = targets[index];
    if (!(target instanceof HTMLElement)) return;
    for (let box = target.parentElement; box !== null && box !== layer; box = box.parentElement)
      if (targets.includes(box)) return;
    const end = (animation.effect as KeyframeEffect).getKeyframes().at(-1);
    const style = getComputedStyle(target);
    for (const property of SIZES[axis]) {
      const value = end?.[property];
      if (typeof value !== "string") continue;
      const now =
        property === SIZES[axis][0]
          ? sizeOf(target, axis)
          : Number.parseFloat(style[property]) || 0;
      size += Number.parseFloat(value) - now;
    }
  });
  return size;
}
