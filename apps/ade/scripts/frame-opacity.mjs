// How the motion checks read an opacity painted in a frame (ADE motion, "The six motion rules").

/** A text counts as showing above this opacity, and as fully shown at or above `WHOLE`. */
export const SHOWS = 0.05;
export const WHOLE = 0.95;

/** An opacity as a sentence names it. */
export const fixed = (value) => value.toFixed(2);
