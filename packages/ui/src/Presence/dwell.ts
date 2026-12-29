import { type Dispatch, type SetStateAction, useCallback, useLayoutEffect, useRef } from "react";
import { motion } from "@lervo/design-tokens";

import { dwelt, type PresenceState } from "../presence-layers";

/**
 * Times the dwell of the content that shows (ADE motion, "The six motion rules", 2), and lets the
 * change that waits take the place at its end. The end changes nothing on screen unless a change
 * waits, so it is kept beside the state: as state, it drew every place again 800 ms after its
 * content showed. Returns the state as it stands when a change comes, whose dwell may be over; the
 * change then takes the place in its own commit, where whoever asked for it looks for it.
 */
export function useDwell(
  state: PresenceState,
  setState: Dispatch<SetStateAction<PresenceState>>,
): (state: PresenceState) => PresenceState {
  const { dwelling } = state;
  const waits = state.pending !== null;
  /** The id of the layer whose dwell is over. */
  const over = useRef<number | null>(null);
  const waiting = useRef(false);
  useLayoutEffect(() => {
    waiting.current = waits;
    // The dwell may have ended between the render that made the change wait and its commit.
    if (waits && dwelling !== null && over.current === dwelling)
      setState((current) => dwelt(current, dwelling));
  }, [dwelling, setState, waits]);
  useLayoutEffect(() => {
    over.current = null;
    if (dwelling === null) return;
    const timer = setTimeout(() => {
      over.current = dwelling;
      if (waiting.current) setState((current) => dwelt(current, dwelling));
    }, motion.dwellMs);
    return () => clearTimeout(timer);
  }, [dwelling, setState]);
  return useCallback(
    (now) =>
      now.dwelling !== null && now.dwelling === over.current ? dwelt(now, now.dwelling) : now,
    [],
  );
}
