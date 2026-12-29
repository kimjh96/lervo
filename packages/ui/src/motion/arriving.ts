import { createContext, type RefObject, useLayoutEffect, useRef, useState } from "react";

import { motionsOf } from "./ended";

/**
 * Whether the content around a place is arriving: a `Presence` layer or a `ViewPresence` view that
 * still fades in. A place that mounts with its arriving holder shows its content at once, so the
 * content fades on the holder's clock alone instead of fading again inside it, which would show it
 * at the square of the holder's opacity on the way in and at the holder's on the way out (ADE motion,
 * "Coming and going"; pli_7361879e).
 */
export const Arriving = createContext(false);

/**
 * Runs `then` once each motion `animations` hold has ended, played out or cancelled; a motion that
 * repeats without end, such as a breath, is not waited for. A view's arrival and its copy's leaving
 * end on their own fades, not on a clock: a clock started at the change ran out while a late first
 * frame still held the fade back, so a view's marks came off as it still faded in, and a
 * conversation placed then faded again inside it (pli_ab3a5e38, as pli_31daa156 for the window).
 */
export function afterMotion(animations: readonly Animation[], then: () => void): void {
  const ending = animations.filter(
    (animation) => animation.effect?.getComputedTiming().iterations !== Infinity,
  );
  void Promise.allSettled(ending.map((animation) => animation.finished)).then(then);
}

/**
 * Whether a holder whose parts fade in once as it mounts still arrives: from its mount until the
 * motions it mounted with have ended (`afterMotion`). A holder gives it through `Arriving`, so what
 * it shows then, such as the window's first conversation placed while the window fades in, fades
 * with it alone. Under reduced motion the fades last no time, so they end at once.
 */
export function useArrivesOnMount<Holder extends HTMLElement>(): {
  arriving: boolean;
  holder: RefObject<Holder | null>;
} {
  const [arriving, setArriving] = useState(true);
  const holder = useRef<Holder>(null);
  useLayoutEffect(() => {
    let mounted = true;
    const motions = holder.current === null ? [] : motionsOf(holder.current, { subtree: true });
    afterMotion(motions, () => {
      if (mounted) setArriving(false);
    });
    return () => {
      mounted = false;
    };
  }, []);
  return { arriving, holder };
}
