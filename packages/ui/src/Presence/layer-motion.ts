import { type Dispatch, type RefObject, type SetStateAction, useLayoutEffect, useRef } from "react";

import {
  fadeOnFromFrozen,
  fadesOf,
  LAYER,
  markLeaving,
  reducedMotion,
  restartLeaving,
  turnAround,
} from "../motion";
import { left, type PresenceState, returned, whole } from "../presence-layers";

/** Calls `then` once every fade has finished; a cancelled one ends nothing. */
const afterFades = (fades: readonly Animation[], then: () => void) =>
  void Promise.all(fades.map((fade) => fade.finished)).then(then, () => {});

/** Glass that rose leaves by its glass and turns back by running that leaving backward. */
const isGlass = (child: HTMLElement) => child.getAttribute("data-arrival") === "rise";

/**
 * Runs a fade the other way from where it is. `reverse()` starts a fade that has not moved yet from
 * its far end: glass that came back within a frame of leaving went out whole, then faded in again.
 */
const turnRound = (fade: Animation) => {
  fade.playbackRate = -fade.playbackRate;
};

/**
 * Plays a place's layers as its state says (ADE motion, "The six motion rules"). Each change
 * starts one clock for the whole place (rule 3): content that arrives fades in from nothing,
 * content that comes back fades in from the opacity on screen, and every layer that leaves fades
 * out from the opacity on screen, all over the same time, so the place's opacities sum to one in
 * every frame. Once a leaving layer's fade ends, it is gone, and content that becomes whole starts
 * its dwell. Under reduced motion a leaving layer is gone in the commit that starts its leaving.
 * Glass that came back runs its leaving backward, and leaves again forward. The layer elements
 * carry `data-layer` with their ids.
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
    const goneOf = (id: number) => () => setState((current) => left(current, id));
    // The layers whose fade starts now, on the clock this change starts, if it starts one.
    const started = new Set<HTMLElement>();
    let clock = false;
    for (const child of children) {
      const layer = layerOf(child);
      if (layer === undefined) continue;
      const marked = child.hasAttribute("data-leaving");
      if (layer.leaving !== false && !marked) {
        markLeaving(child, layer.leaving);
        started.add(child);
        // A leaving without a length is over in the commit that starts it. Its fades report their
        // end a task later, and a frame between the two drew the place still open with nothing in it.
        if (reducedMotion()) goneOf(layer.id)();
        else afterFades(fadesOf(child), goneOf(layer.id));
      } else if (layer.leaving === false && !layer.returning && marked) fadeOnFromFrozen(child);
      else if (layer.returning && marked && !isGlass(child)) {
        const turn = turnAround(child);
        started.add(child);
        clock = true;
        afterFades(turn === null ? [] : [turn], () =>
          setState((current) => returned(current, layer.id)),
        );
      }
      if (!child.hasAttribute("data-leaving")) continue;
      // Glass that came back runs its leaving backward; glass that leaves again, forward again.
      const back = layer.returning;
      for (const fade of fadesOf(child)) {
        if ((back && fade.playbackRate > 0) || (!back && fade.playbackRate < 0)) {
          turnRound(fade);
          if (!back) afterFades([fade], goneOf(layer.id));
        }
      }
      if (back)
        afterFades(fadesOf(child), () => setState((current) => returned(current, layer.id)));
    }
    for (const child of children) {
      const layer = layerOf(child);
      if (layer === undefined || layer.leaving !== false || known.current.has(child)) continue;
      known.current.add(child);
      clock = true;
      const arrivals = layer.still ? [] : fadesOf(child);
      afterFades(arrivals, () => setState((current) => whole(current, layer.id)));
    }
    // Content that arrives or comes back starts a clock: what still leaves from an earlier change
    // leaves again from where it is, over the same time, so no layer runs on a clock of its own.
    if (clock)
      for (const child of children)
        if (child.hasAttribute("data-leaving") && !started.has(child) && !isGlass(child))
          restartLeaving(child);
  });
}
