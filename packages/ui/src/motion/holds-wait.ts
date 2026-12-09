import { createContext } from "react";

/**
 * How a wait tells the nearest Presence layer that it holds one (ADE motion, rule 2): the layer's
 * Presence then ends that layer without a dwell, whoever renders it, because a wait is no content a
 * person reads and it ends when what it waits for ends (pli_7a148077). It returns the call that
 * takes the wait back. Outside a Presence, nothing holds the wait.
 */
export const HoldsWait = createContext<(() => () => void) | null>(null);
