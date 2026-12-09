// What an opening's frames say (ADE motion, "Coming and going"; pli_ca7c1d62). Kept apart from the
// page so a test can hand it frames: an opening that showed no motion must stay unmeasured, never
// read as one that stepped by nothing.

/** One frame of an opening: when it was drawn, and the opening's time in it, if it had begun. */
export interface OpeningFrame {
  at: number;
  time: number | null;
}

/**
 * The largest step of the opening's time between two drawn frames, counting the first from the
 * motion's start, so a first frame drawn late reads as the part it skipped; `null` when no frame
 * showed the opening, which leaves nothing to judge.
 */
export function largestStep(frames: readonly OpeningFrame[]): number | null {
  let largest: number | null = null;
  let previous = 0;
  for (const frame of frames) {
    if (frame.time === null) continue;
    largest = Math.max(largest ?? 0, frame.time - previous);
    previous = frame.time;
  }
  return largest;
}

/**
 * The largest step over every opening in `steps`, by name; `null` when any opening was not
 * measured, since the ones that were cannot speak for it.
 */
export function largestOfAll(steps: readonly (number | null)[]): number | null {
  const measured = steps.flatMap((step) => (step === null ? [] : [step]));
  if (steps.length === 0 || measured.length < steps.length) return null;
  return Math.max(...measured);
}

/**
 * The largest step over every motion an opening played, each counted from its own start, so a
 * short motion that ended first cannot stand for one a late frame skipped; `null` when no motion
 * showed, which leaves nothing to judge.
 */
export function largestOfMotions(motions: readonly (readonly OpeningFrame[])[]): number | null {
  let largest: number | null = null;
  for (const frames of motions) {
    const step = largestStep(frames);
    if (step !== null) largest = Math.max(largest ?? 0, step);
  }
  return largest;
}
