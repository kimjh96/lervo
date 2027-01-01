import { createContext, useContext, useLayoutEffect } from "react";

import { Arriving } from "../motion";

/** What a place in a view tells the view's `ViewPresence`, and what it learns from it. */
export interface ViewStand {
  /** Says that a place has nothing to show yet; returns what takes it back. */
  readonly wait: () => () => void;
  /**
   * Whether the view's arrival has begun, so its fade no longer stands for what shows from now on.
   */
  readonly begun: boolean;
  /** Whether the view is on screen, or on its way there: not while it waits unseen. */
  readonly seen: boolean;
}

export const Stand = createContext<ViewStand | null>(null);

/**
 * Says whether this place, the reason its view is opened, still has nothing to show. While it
 * `waits`, `ViewPresence` keeps the old view whole and the new one unseen, then names
 * the wait after `motion.waitMs` (ADE motion, "Changing views").
 */
export function useViewWait(waits: boolean): void {
  const wait = useContext(Stand)?.wait;
  useLayoutEffect(() => (waits ? wait?.() : undefined), [waits, wait]);
}

/**
 * Whether the arrival of the view around this place has begun. What the place shows only after that
 * takes `ownArrival` and fades in on its own, because the view's fade would show it from its middle.
 */
export const useViewBegun = (): boolean => useContext(Stand)?.begun ?? false;

/**
 * Whether the view around this place is on screen. While it waits unseen its `ViewPresence` names
 * the wait, so a place in it that names its own does so only once the view is seen.
 */
export const useViewSeen = (): boolean => useContext(Stand)?.seen ?? true;

/**
 * Whether the view around this place is on screen and still fades in. Nothing in it changes height
 * meanwhile: what comes then waits for the fade's end (ADE motion, "Changing views").
 */
export const useViewArrives = (): boolean => {
  const arriving = useContext(Arriving);
  return useViewSeen() && arriving;
};

/** What marks a part that fades in on its own once it has something to show (`useViewBegun`). */
export const ownArrival = { "data-own-arrival": "" } as const;
