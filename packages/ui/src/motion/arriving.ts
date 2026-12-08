import { createContext, type SyntheticEvent, useCallback, useState } from "react";

/**
 * Whether the content around a place is arriving: a `Presence` layer or a `ViewPresence` view that
 * still fades in. A place that mounts with its arriving holder shows its content at once, so the
 * content fades on the holder's clock alone instead of fading again inside it, which would show it
 * at the square of the holder's opacity on the way in and at the holder's on the way out (ADE motion,
 * "Coming and going"; pli_7361879e).
 */
export const Arriving = createContext(false);

/**
 * Whether a holder that fades in once as it mounts still arrives: from its mount until its own fade
 * ends, which `ended` hears. A holder gives it through `Arriving`, so what it shows then, such as the
 * window's first conversation placed while the window fades in, fades with it alone. The fade's own
 * end decides, not a timer: a timer started as the holder mounted ran out while a slow first frame
 * still held the fade back, and a conversation placed then faded again inside the window
 * (pli_31daa156). Under reduced motion the fade lasts no time, so it ends at once.
 */
export function useArrivesOnMount(): {
  arriving: boolean;
  ended: (event: SyntheticEvent<HTMLElement>) => void;
} {
  const [arriving, setArriving] = useState(true);
  // A fade within the holder, such as a row's, ends there too and bubbles up; only its own counts.
  const ended = useCallback((event: SyntheticEvent<HTMLElement>) => {
    if (event.target === event.currentTarget) setArriving(false);
  }, []);
  return { arriving, ended };
}
