import { createContext } from "react";

/**
 * Whether what renders here sits in a `Presence` layer that leaves, its own or one around it.
 * Content that leaves only fades out: a part that had not shown yet, such as a wait's words, never
 * shows then, since it would first appear after what replaced it (pli_1b46098c).
 */
export const LayerLeaves = createContext(false);
