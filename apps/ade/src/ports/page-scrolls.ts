/** One wheel event as the page took it. */
export interface PageWheel {
  /** Since the scroll began. */
  readonly atMs: number;
  /** How long after the event was made the page came to it. */
  readonly ageMs: number;
  readonly delta: number;
}

/** One frame the page painted during a scroll. */
export interface PageFrame {
  /** When it had painted, since the scroll began. */
  readonly atMs: number;
  /** From the frame's first script until it had painted. */
  readonly paintMs: number;
  /** What drawing the conversation took since the frame before was read, its layout reads included. */
  readonly drawMs: number;
  /** The scroll place, how much of its change the list wrote, and the list's height. */
  readonly top: number;
  readonly written: number;
  readonly list: number;
  /** Rows that joined the conversation's window before the first and after the last. */
  readonly rowsBefore: number;
  readonly rowsAfter: number;
  /** Rows the frame mounted. */
  readonly mounted: number;
}

/**
 * What the page did while a reader scrolled the conversation (ADE conversation scroll, "The record
 * of a scroll"). It holds numbers alone, never a word of the conversation.
 */
export interface PageScroll {
  /** The time of day it began, which what the display showed is matched by. */
  readonly startedAtMs: number;
  readonly wheels: readonly PageWheel[];
  readonly frames: readonly PageFrame[];
  /** Frames and wheel events past the most one scroll holds. */
  readonly uncounted: number;
}

/** When a scroll is over and how much of it is kept, as in the shell's own record of it. */
export interface ScrollLimits {
  /** How long after its last wheel event a scroll is over. */
  readonly restMs: number;
  /** The most frames, and the most wheel events, one scroll holds. */
  readonly most: number;
}

/** Keeps what the page did during each scroll on this computer. */
export interface PageScrollLog {
  /** The limits every scroll is recorded within, or null when they cannot be had. */
  limits(): Promise<ScrollLimits | null>;
  record(scroll: PageScroll): void;
}
