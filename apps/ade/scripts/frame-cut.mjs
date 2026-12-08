// When a value painted frame by frame is cut (ADE motion, rule 3): the status line check judges the
// dot's opacity this way.

/**
 * A cut is a change in one 16 ms frame of at least `CUT`, more than `SUDDEN` times the change in
 * the frame before it, or of at least `LIMIT` whatever came before. A motion's change grows from
 * frame to frame, so it never jumps like the first; a fixed largest change alone would let through
 * a cut that lands near the new value. A motion that speeds up still never moves `LIMIT` in one
 * frame: the largest change the scenes measure is 0.108 (`tones` at 2672 ms), so a cut that comes
 * after frames already moving, as one partway through a fade does, is still caught (Orin,
 * 2026-12-07).
 */
const CUT = 0.05;
const SUDDEN = 3;
const LIMIT = 0.2;

/**
 * Whether a frame's change of `step` is a cut after a change of `earlier` in the frame before it. A
 * frame with no frame read before it counts its earlier change as 0.
 */
export const isCut = (step, earlier) => step >= LIMIT || (step >= CUT && step > SUDDEN * earlier);
