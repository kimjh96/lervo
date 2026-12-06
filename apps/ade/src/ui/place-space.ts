import { useCallback, useLayoutEffect, useRef } from "react";

import { motion } from "../design/generated/motion";
import { closedMargins, marginsOf, moveSpace, sizeOf, type SpaceAxis, spaceStep } from "./space";

/**
 * Moves a Presence place's space with its layers (ADE motion, "Space"): it opens when content
 * arrives in an empty place, closes when the last content leaves, and resizes from the old content
 * to the new, each with the content's fade, and the gap its parent puts beside it comes and goes
 * with it (ADE motion, rule 4). A place that mounts with its content opens at once.
 * `structure` names the layers, `key+` for the shown one and `key-` for each leaving one. Returns
 * the callback ref for the place's element, which is a `div` or a `span`.
 */
export function usePlaceSpace(structure: string, axis: SpaceAxis) {
  const element = useRef<HTMLElement>(null);
  const previous = useRef<string | null>(null);
  const animation = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = structure;
    const place = element.current;
    if (before === null || place === null) return;
    const step = spaceStep(before, structure);
    if (step === "none") return;
    const state = animation.current?.playState;
    const running = state === "running";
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
    const moving = running || state === "finished";
    const from = moving
      ? sizeOf(place, axis)
      : step === "open"
        ? 0
        : Math.max(0, ...old.map((layer) => sizeOf(layer, axis)));
    const current = marginsOf(place, axis);
    animation.current?.cancel();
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
    });
  }, [structure, axis]);
  return useCallback((node: HTMLElement | null) => {
    element.current = node;
  }, []);
}
