import { createContext, useContext, useLayoutEffect } from "react";

/** The layer content stands in: whether it leaves, and where content says it shows nothing yet. */
export const OwnLayer = createContext<{
  readonly leaving: boolean;
  readonly setEmpty: (empty: boolean) => void;
} | null>(null);

/**
 * For content that is all its `Presence` layer holds and shows nothing at first, such as a wait too
 * short to name: tells the place while it is `empty`, so what nobody has seen does not dwell, and
 * answers whether the layer already leaves, when it must not begin to show.
 */
export function useEmptyLayer(empty: boolean): { leaving: boolean } {
  const own = useContext(OwnLayer);
  const setEmpty = own?.setEmpty;
  // Before paint, so the place never counts the empty layer as seen.
  useLayoutEffect(() => setEmpty?.(empty), [setEmpty, empty]);
  return { leaving: own?.leaving === true };
}
