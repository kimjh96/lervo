// When a value painted frame by frame is cut (ADE motion, rule 3): the motion rules check and the
// status line check both judge an opacity this way.

/**
 * A cut is a change in one 16 ms frame of at least `CUT`, more than `SUDDEN` times the change in
 * the frame before it. A motion's change grows from frame to frame, so it never jumps like this; a
 * fixed largest change would let through a cut that lands near the new value.
 */
const CUT = 0.05;
const SUDDEN = 3;

/**
 * Whether a frame's change of `step` is a cut after a change of `earlier` in the frame before it. A
 * frame with no frame read before it counts its earlier change as 0.
 */
export const isCut = (step, earlier) => step >= CUT && step > SUDDEN * earlier;
