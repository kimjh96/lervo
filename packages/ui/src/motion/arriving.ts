import { createContext } from "react";

/**
 * Whether the content around a place is arriving: a `Presence` layer or a `ViewPresence` view that
 * still fades in. A place that mounts with its arriving holder shows its content at once, so the
 * content fades on the holder's clock alone instead of fading again inside it, which would show it
 * at the square of the holder's opacity on the way in and at the holder's on the way out (ADE motion,
 * "Coming and going"; pli_7361879e).
 */
export const Arriving = createContext(false);
