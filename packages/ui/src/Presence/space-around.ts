import { createContext } from "react";

/**
 * Whether what is around a place moves the space of all it holds, as a disclosure that `folds` does.
 * The places inside then move none of their own: two spaces that moved one height showed its end for
 * a frame between them, 381 px in the middle of an opening (Orin, pli_0d4ff971).
 */
export const SpaceAround = createContext(false);
