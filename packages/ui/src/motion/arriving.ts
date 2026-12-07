import { createContext, useEffect, useState } from "react";

import { enteringMs } from "./reduced-motion";

/**
 * Whether the content around a place is arriving: a `Presence` layer or a `ViewPresence` view that
 * still fades in. A place that mounts with its arriving holder shows its content at once, so the
 * content fades on the holder's clock alone instead of fading again inside it, which would show it
 * at the square of the holder's opacity on the way in and at the holder's on the way out (ADE motion,
 * "Coming and going"; pli_7361879e).
 */
export const Arriving = createContext(false);

/**
 * Whether a holder that fades in once as it mounts, over `motion.duration.enter`, still arrives:
 * from its mount until that fade ends. A holder gives it through `Arriving`, so what it shows then,
 * such as the window's first conversation placed while the window fades in, fades with it alone.
 */
export function useArrivesOnMount(): boolean {
  const [arriving, setArriving] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setArriving(false), enteringMs());
    return () => clearTimeout(timer);
  }, []);
  return arriving;
}
