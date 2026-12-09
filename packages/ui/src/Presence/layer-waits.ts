import { createElement, type ReactNode, useCallback, useState } from "react";

import { HoldsWait } from "../motion";

/** `held` with `id`'s count of waits moved by `by`; a layer at none leaves the map. */
function counted(held: ReadonlyMap<number, number>, id: number, by: 1 | -1) {
  const next = new Map(held);
  const count = (held.get(id) ?? 0) + by;
  if (count > 0) next.set(id, count);
  else next.delete(id);
  return next;
}

/**
 * Which of a Presence's layers hold a wait (ADE motion, rule 2). A wait in a layer holds it from
 * its mount to its unmount through `HoldsWait`, so the Presence ends that layer without a dwell for
 * every caller, not only one that passes `dwell={false}` (pli_7a148077).
 */
export function useLayerWaits() {
  const [held, setHeld] = useState<ReadonlyMap<number, number>>(() => new Map());
  const hold = useCallback((id: number) => {
    setHeld((current) => counted(current, id, 1));
    return () => setHeld((current) => counted(current, id, -1));
  }, []);
  return { holdsWait: (id: number) => held.has(id), hold };
}

/** Lets a wait inside layer `id` hold it. */
export function LayerWaits(props: {
  id: number;
  hold: (id: number) => () => void;
  children: ReactNode;
}) {
  const { id, hold } = props;
  const holdHere = useCallback(() => hold(id), [hold, id]);
  return createElement(HoldsWait.Provider, { value: holdHere }, props.children);
}
