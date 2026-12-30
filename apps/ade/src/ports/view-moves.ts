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

/**
 * One time "Jump to latest" showed (ADE conversation scroll, "The record of a move"), in whole
 * pixels and milliseconds. Like a move, it holds no word of the conversation.
 */
export interface JumpShown {
  /** When the first painted frame showed the button. */
  readonly atMs: number;
  /** Until the first frame without it, and how much of that the view stood at the end. */
  readonly shownMs: number;
  readonly atEndMs: number;
  /** Whether the conversation closed with the button still shown. */
  readonly closed: boolean;
  /** Whether the list had held the view at the end until then, so without the button. */
  readonly live: boolean;
  /**
   * Whether the list judged that the reader had scrolled up as it let the view go from the end, and
   * whether a wheel or a key that turns up was heard just before that.
   */
  readonly up: boolean;
  readonly turnedUp: boolean;
  /** Whether one that turns down was heard in the same time. */
  readonly turnedDown: boolean;
  /** How far the view had just scrolled by the list's writes, and by anything else; down is positive. */
  readonly written: number;
  readonly read: number;
  /** The distance from the end as it showed, the farthest while it did, and as it went. */
  readonly fromEnd: number;
  readonly farthest: number;
  readonly fromEndAfter: number;
  /** Rows that had just come after the last, and how the list's and the view's height changed. */
  readonly rowsAfter: number;
  readonly listChange: number;
  readonly viewChange: number;
  /** What the reader last did, and how long before; 0 with `none`. */
  readonly input: LastInput;
  readonly inputAgoMs: number;
  /** How long the conversation had been open. */
  readonly openForMs: number;
}

/** Keeps what the view did on this computer, so what someone saw can be read afterward. */
export interface ViewMoveLog {
  record(move: ViewMove): void;
  jumpShown(shown: JumpShown): void;
}
