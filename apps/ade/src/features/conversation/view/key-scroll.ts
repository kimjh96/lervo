import type { Virtualizer } from "@tanstack/react-virtual";
import { useState } from "react";

import { afterFrames, FRAMES_TOLD } from "./scroll-thread";

/** Knows of a scroll a key asked for before any scroll tells it. */
export interface KeyScroll {
  /** Notes a key that scrolls `list`, turning it by `deltaY`. */
  readonly asks: (list: Element, deltaY: number) => void;
  /** Whether a key's scroll may still be to come. */
  readonly awaited: () => boolean;
}

/**
 * The page hears a key a frame or more before the scroll it asks for, and any write of the list in
 * between ends that scroll: the view moves by none. The virtualizer knows only a scroll it was told
 * of, so by it the list still rests there. The rows of an opened conversation land each time the
 * list rests, and where some landed 5 to 16 ms after Page Up, the key was lost (pli_6f867c2a).
 *
 * So the list does not rest from a key on until its scroll had the time to be told, from when on the
 * virtualizer knows of it. `onOver` is called once that time is over.
 *
 * A wheel needs none of it: a write as a distance leaves its scroll running (`distanceScroll`).
 */
export function keyScroll(onOver: () => void): KeyScroll {
  let last: object | null = null;
  return {
    asks: (list, deltaY) => {
      const end = list.scrollHeight - list.clientHeight;
      if (deltaY < 0 ? list.scrollTop <= 0 : list.scrollTop >= end) return;
      const key = {};
      last = key;
      afterFrames(FRAMES_TOLD, () => {
        if (last !== key) return;
        last = null;
        onOver();
      });
    },
    awaited: () => last !== null,
  };
}

/**
 * That of the list. A key that scrolled nothing leaves no scroll whose end commits the list, so it
 * is committed here, and what waited for it to rest goes on.
 */
export function useKeyScroll(virtualizer: Virtualizer<HTMLDivElement, Element>): KeyScroll {
  const [, setOver] = useState(0);
  const [keyed] = useState(() =>
    keyScroll(() => {
      if (!virtualizer.isScrolling) setOver((over) => over + 1);
    }),
  );
  return keyed;
}
