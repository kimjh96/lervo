import type { Virtualizer } from "@tanstack/react-virtual";
import { useState } from "react";

import { afterFrames, FRAMES_TOLD } from "./scroll-thread";

/** Knows of a scroll a key asked for before any scroll tells it. */
export interface KeyScroll {
  /** Notes a key that scrolls `list`, turning it by `deltaY`. */
  readonly asks: (list: Element, deltaY: number) => void;
  /** Whether a key's scroll may still be to come. */
  readonly awaited: () => boolean;
  /** Whether a key's scroll may still be to come, or runs: a write of the list would end it. */
  readonly runs: () => boolean;
  /** Notes a wheel, which takes the scroll over: a write as a distance leaves its scroll running. */
  readonly wheeled: () => void;
}

/**
 * How long a key's scroll runs at most, from the key on. WebKit takes 210 to 240 ms for Page Up and
 * for Home over 300 rows alike. The list's own writes tell scrolls too, so by them it would not end.
 */
const KEY_SCROLL_MS = 300;

/**
 * The page hears a key a frame or more before the scroll it asks for, and any write of the list in
 * between ends that scroll: the view moves by none. The virtualizer knows only a scroll it was told
 * of, so by it the list still rests there. The rows of an opened conversation land each time the
 * list rests, and where some landed 5 to 16 ms after Page Up, the key was lost (pli_6f867c2a).
 *
 * So the list does not rest from a key on until its scroll had the time to be told, from when on the
 * virtualizer knows of it. `onOver` is called once that time is over.
 *
 * The scroll it asks for runs on for several frames after that. What the list can leave for later
 * waits that long too (`runs`): as the rows above were measured again, four a frame, each frame's
 * write ended Page Up within 50 px (pli_a4383d3d). A wheel ends that wait, or it would show the rows
 * above before their heights are known. It needs none of its own (`distanceScroll`).
 */
export function keyScroll(onOver: () => void): KeyScroll {
  let last: object | null = null;
  let running: ReturnType<typeof setTimeout> | undefined;
  const over = () => {
    clearTimeout(running);
    running = undefined;
  };
  const awaited = () => last !== null;
  return {
    asks: (list, deltaY) => {
      const end = list.scrollHeight - list.clientHeight;
      if (deltaY < 0 ? list.scrollTop <= 0 : list.scrollTop >= end) return;
      const key = {};
      last = key;
      over();
      running = setTimeout(over, KEY_SCROLL_MS);
      afterFrames(FRAMES_TOLD, () => {
        if (last !== key) return;
        last = null;
        onOver();
      });
    },
    awaited,
    runs: () => running !== undefined,
    wheeled: over,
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
