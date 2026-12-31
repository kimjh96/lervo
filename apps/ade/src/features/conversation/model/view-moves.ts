import type { LastInput, ViewMove } from "../../../ports";

/**
 * How far a row can move with no reader behind it and still not count: the browser rounds the
 * scroll place and rows are laid out to the fraction of a pixel.
 */
const STILL_PX = 2;
/**
 * How far one frame can carry the rows up at the live end and still be the view following a line
 * of text: the list's text is laid out on lines shorter than this.
 */
const FOLLOWED_LINE_PX = 32;
/** A move is over once the view was seen standing still for longer than this. */
const APART_MS = 150;
/**
 * The longest the frames seen before a move's last one cover, so a move without end is still
 * recorded. The wait before that last frame, as in a hidden window, comes on top of it. `gapMs`
 * alone does not show such a stop, because it also counts the wait before the first frame.
 */
const LONGEST_MS = 1000;
/** What came this long before a move is told with it. */
const BEFORE_MS = 250;

/** What happened to the conversation's view from one painted frame to the next. */
export interface ViewFrame {
  /** On the page's own clock, which spans are measured by and which stops while the Mac sleeps. */
  readonly atMs: number;
  /** The time of day, which a move is recorded under. */
  readonly clockMs: number;
  /** The wait before it: since the frame before it began or was read, whichever is longer. */
  readonly gapMs: number;
  /** How far a row that both frames show moved on screen; null when they share none. */
  readonly shift: number | null;
  /** The scroll place, and how much of its change the list itself wrote. */
  readonly topBefore: number;
  readonly top: number;
  readonly written: number;
  /** The farthest the view scrolls. */
  readonly endBefore: number;
  readonly end: number;
  /** Whether the view stood at the end before the frame. */
  readonly live: boolean;
  readonly rowsBefore: number;
  readonly rowsAfter: number;
  readonly listChange: number;
  readonly viewChange: number;
  readonly input: LastInput;
  readonly inputAgoMs: number;
  readonly openForMs: number;
}

/** What came with a frame, kept a moment in case a move follows it. */
type Came = Pick<ViewFrame, "atMs" | "rowsBefore" | "rowsAfter" | "listChange" | "viewChange">;

/** A move while its frames still come. */
interface OpenMove {
  readonly first: ViewFrame;
  readonly came: Came[];
  last: ViewFrame;
  /** When the first frame after `last` showed the view standing still; null before one did. */
  stoodAt: number | null;
  frames: number;
  moved: number;
  largest: number;
  read: number;
  gapMs: number;
}

/**
 * How far the reader's own scroll moved the view: the change the list did not write. A list that
 * gets shorter under a view near its end makes the browser pull the view back, which no reader did.
 */
export function readerScroll(frame: ViewFrame): number {
  const pulledBack =
    frame.end < frame.endBefore &&
    frame.topBefore <= frame.endBefore &&
    frame.topBefore > frame.end;
  return pulledBack ? 0 : frame.top - frame.topBefore - frame.written;
}

/**
 * Judges which moves of the view no reader made. A row should move on screen by the reader's
 * scroll and nothing else; the rest of its move is the jump. At the live end the view follows what
 * arrives, so there a frame that carries the rows up by a line or less is no jump.
 */
export class ViewMoves {
  private open: OpenMove | null = null;
  private recent: Came[] = [];
  private unread = 0;
  /** When the last frame taken was read. */
  private seenAt = 0;

  /** Takes a frame, and returns the move it ended, if any. */
  take(frame: ViewFrame): ViewMove | null {
    while (this.recent[0] !== undefined && frame.atMs - this.recent[0].atMs > BEFORE_MS)
      this.recent.shift();
    if (frame.rowsBefore || frame.rowsAfter || frame.listChange || frame.viewChange)
      this.recent.push(frame);
    const ended = this.isOver() ? this.end() : null;
    this.seenAt = frame.atMs;
    if (frame.shift === null) {
      this.unread += 1;
      this.stand(frame);
      return ended;
    }
    const read = readerScroll(frame);
    const jump = frame.shift + read;
    const follows = frame.live && jump < 0 && jump >= -FOLLOWED_LINE_PX;
    if (Math.abs(jump) >= STILL_PX && !follows) this.add(frame, jump, read);
    else this.stand(frame);
    return ended;
  }

  /** Whether a move still waits for its last frame. */
  get waits(): boolean {
    return this.open !== null;
  }

  /** Ends the move under way, as when the conversation closes. */
  end(): ViewMove | null {
    const move = this.open;
    this.open = null;
    if (move === null) return null;
    const { first, last } = move;
    const came = (field: Exclude<keyof Came, "atMs">) =>
      Math.round(move.came.reduce((sum, one) => sum + one[field], 0));
    const unreadFrames = this.unread;
    this.unread = 0;
    return {
      atMs: first.clockMs,
      spanMs: Math.round(last.atMs - first.atMs),
      frames: move.frames,
      moved: Math.round(move.moved),
      largest: Math.round(move.largest),
      read: Math.round(move.read),
      gapMs: Math.round(move.gapMs),
      live: first.live,
      fromEndBefore: Math.round(first.endBefore - first.topBefore),
      fromEndAfter: Math.round(last.end - last.top),
      rowsBefore: came("rowsBefore"),
      rowsAfter: came("rowsAfter"),
      listChange: came("listChange"),
      viewChange: came("viewChange"),
      input: first.input,
      inputAgoMs: Math.round(first.inputAgoMs),
      openForMs: Math.round(first.openForMs),
      unreadFrames,
    };
  }

  /**
   * Whether the move under way ended before the frame now taken. Only the frames already seen tell:
   * the time a late frame took shows no view standing still, and counting it would part two frames
   * in a row.
   */
  private isOver(): boolean {
    if (this.open === null) return false;
    const { first, stoodAt } = this.open;
    return (
      this.seenAt - first.atMs > LONGEST_MS ||
      (stoodAt !== null && this.seenAt - stoodAt > APART_MS)
    );
  }

  /** Notes that the view did not move in `frame`. */
  private stand(frame: ViewFrame): void {
    if (this.open !== null) this.open.stoodAt ??= frame.atMs;
  }

  private add(frame: ViewFrame, jump: number, read: number): void {
    // What came before the move is told by the move it led to, and not again by the next one.
    const move = (this.open ??= {
      first: frame,
      came: [],
      last: frame,
      stoodAt: null,
      frames: 0,
      moved: 0,
      largest: 0,
      read: 0,
      gapMs: 0,
    });
    move.came.push(...this.recent);
    this.recent = [];
    move.last = frame;
    move.stoodAt = null;
    move.frames += 1;
    move.moved += jump;
    if (Math.abs(jump) > Math.abs(move.largest)) move.largest = jump;
    move.read += read;
    move.gapMs = Math.max(move.gapMs, frame.gapMs);
  }
}
