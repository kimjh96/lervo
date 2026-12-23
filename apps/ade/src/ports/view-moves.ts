/** What the reader last did before a move. It names the kind of input, never the key or place. */
export type LastInput = "none" | "wheel" | "key" | "pointer";

/**
 * One move of the conversation's view that no reader made (ADE conversation scroll, "The record of
 * a move"), in whole pixels and milliseconds. It holds numbers, a flag, and an input's kind, never
 * a word of the conversation.
 */
export interface ViewMove {
  /** When the move began. */
  readonly atMs: number;
  /** From its first frame to its last, and how many frames moved. */
  readonly spanMs: number;
  readonly frames: number;
  /** How far the rows moved on screen in all, and in the frame that moved most; down is positive. */
  readonly moved: number;
  readonly largest: number;
  /** How far the reader scrolled during those frames; toward the end is positive. */
  readonly read: number;
  /** The longest time between two of its frames. */
  readonly gapMs: number;
  /** Whether the view stood at the end before it, and its distance from the end around it. */
  readonly live: boolean;
  readonly fromEndBefore: number;
  readonly fromEndAfter: number;
  /** Rows that came before the first and after the last, just before it or during it. */
  readonly rowsBefore: number;
  readonly rowsAfter: number;
  /** How the list's height and the view's changed, just before it or during it. */
  readonly listChange: number;
  readonly viewChange: number;
  /** What the reader last did, and how long before; 0 with `none`. */
  readonly input: LastInput;
  readonly inputAgoMs: number;
  /** How long the conversation had been open. */
  readonly openForMs: number;
  /** Frames since the last move in which no row stayed to measure by, so a move could be missed. */
  readonly unreadFrames: number;
}

/** Keeps the view's moves on this computer, so a jump someone saw can be read afterward. */
export interface ViewMoveLog {
  record(move: ViewMove): void;
}
