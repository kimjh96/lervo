import { type Dispatch, type RefObject, type SetStateAction, useLayoutEffect, useRef } from "react";

import { fadeOnFromFrozen, fadesOf, LAYER, markLeaving } from "../motion";
import { left, type PresenceState, returned, whole } from "./presence-layers";

/** How long the fades of the layers that leave still run, in milliseconds. */
function remainingMs(layers: readonly HTMLElement[]): number {
  let longest = 0;
  for (const layer of layers)
    for (const fade of fadesOf(layer)) {
      const timing = fade.effect?.getComputedTiming();
      if (timing === undefined || fade.playbackRate <= 0) continue;
      const end = typeof timing.endTime === "number" ? timing.endTime : 0;
      const local = typeof timing.localTime === "number" ? timing.localTime : 0;
      longest = Math.max(longest, end - local);
    }
  return longest;
}

/** Calls `then` once every fade has finished; a cancelled one ends nothing. */
const afterFades = (fades: readonly Animation[], then: () => void) =>
  void Promise.all(fades.map((fade) => fade.finished)).then(then, () => {});

/**
 * Plays a place's layers as its state says (ADE motion, "The six motion rules"). A layer that
 * starts leaving leaves from the opacity on screen; once its fade ends, it is gone. A layer that
 * came back runs its leaving fade backward, and one that leaves again runs it forward again. New
 * content that waits for leaving content arrives the moment that content is gone, and content
 * that becomes whole starts its dwell. The layer elements carry `data-layer` with their ids.
 */
export function useLayerMotion(
  place: RefObject<HTMLElement | null>,
  state: PresenceState,
  setState: Dispatch<SetStateAction<PresenceState>>,
): void {
  const known = useRef(new WeakSet<Element>());
  useLayoutEffect(() => {
    const element = place.current;
    if (element === null) return;
    const children = [...element.children].filter(
      (child): child is HTMLElement => child instanceof HTMLElement && child.hasAttribute(LAYER),
    );
    const layerOf = (child: HTMLElement) =>
      state.layers.find((layer) => String(layer.id) === child.getAttribute(LAYER));
    // Leavings first, so content that waits for them knows how long they still run.
    for (const child of children) {
      const layer = layerOf(child);
      if (layer === undefined) continue;
      const marked = child.hasAttribute("data-leaving");
      if (layer.leaving !== false && !marked) {
        markLeaving(child, layer.leaving);
        afterFades(fadesOf(child), () => setState((current) => left(current, layer.id)));
      } else if (layer.leaving === false && !layer.returning && marked) fadeOnFromFrozen(child);
      if (!child.hasAttribute("data-leaving")) continue;
      // A layer that came back runs its leaving backward; one that leaves again, forward again.
      const back = layer.returning;
      for (const fade of fadesOf(child)) {
        if ((back && fade.playbackRate > 0) || (!back && fade.playbackRate < 0)) {
          fade.reverse();
          if (!back) afterFades([fade], () => setState((current) => left(current, layer.id)));
        }
      }
      if (back)
        afterFades(fadesOf(child), () => setState((current) => returned(current, layer.id)));
    }
    const leaving = children.filter((child) => child.hasAttribute("data-leaving"));
    for (const child of children) {
      const layer = layerOf(child);
      if (layer === undefined || layer.leaving !== false || known.current.has(child)) continue;
      known.current.add(child);
      if (layer.delayed) child.style.animationDelay = `${remainingMs(leaving)}ms`;
      const arrivals = layer.still ? [] : fadesOf(child);
      afterFades(arrivals, () => setState((current) => whole(current, layer.id)));
    }
  });
}
