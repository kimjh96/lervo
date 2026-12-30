import type { JumpShown } from "../../../ports";
import { readerScroll, type ViewFrame } from "./view-moves";

/** What came this long before the button showed, or before the view left the end, is told with it. */
export const BEFORE_MS = 250;

/** What the list knew as it judged that the view had left its end. */
export interface EndLeft {
  /** Whether it judged that the reader had scrolled up. */
  readonly up: boolean;
  /** Whether a wheel or a key that turns up was heard up to `BEFORE_MS` before. */
  readonly turnedUp: boolean;
  /** Whether one that turns down was, in the same time. */
  readonly turnedDown: boolean;
}

/** What a painted frame showed of "Jump to latest", and where it left the view. */
export interface JumpFrame {
  /** Whether the button was drawn, also while it left. */
  readonly shown: boolean;
  /** Whether the frame left the view standing at the list's end. */
  readonly atEnd: boolean;
  /** How the view last left the end; null when nothing judged that it did. */
  readonly left: EndLeft | null;
}

/** The button while it shows. */
interface OpenShowing {
  readonly first: ViewFrame;
  readonly came: readonly ViewFrame[];
  readonly live: boolean;
  readonly left: EndLeft | null;
  last: ViewFrame;
  atEnd: boolean;
  atEndMs: number;
  farthest: number;
}

const fromEnd = (frame: ViewFrame) => frame.end - frame.top;

/**
 * Follows each time "Jump to latest" shows, from the first painted frame with the button to the
 * first without it. The view is read only while something changes, and between two reads it stands
 * where the first of them left it, so the time between them counts for that place.
 */
export class JumpShowings {
  private open: OpenShowing | null = null;
  private recent: ViewFrame[] = [];
  /** Whether a frame showed the conversation without the button. */
  private hidden = false;

  /** Takes a frame, and returns the showing it ended, if any. */
  take(frame: ViewFrame, { shown, atEnd, left }: JumpFrame): JumpShown | null {
    while (this.recent[0] !== undefined && frame.atMs - this.recent[0].atMs > BEFORE_MS)
      this.recent.shift();
    this.recent.push(frame);
    const live = this.hidden;
    this.hidden ||= !shown;
    const showing = this.open;
    if (showing === null) {
      if (shown)
        this.open = {
          first: frame,
          came: [...this.recent],
          live,
          left,
          last: frame,
          atEnd,
          atEndMs: 0,
          farthest: fromEnd(frame),
        };
      return null;
    }
    if (showing.atEnd) showing.atEndMs += frame.atMs - showing.last.atMs;
    showing.last = frame;
    showing.atEnd = atEnd;
    showing.farthest = Math.max(showing.farthest, fromEnd(frame));
    return shown ? null : this.close(showing, frame.atMs, false);
  }

  /** Ends the showing under way at `atMs`, as the conversation closes. */
  end(atMs: number): JumpShown | null {
    const showing = this.open;
    if (showing === null) return null;
    if (showing.atEnd) showing.atEndMs += atMs - showing.last.atMs;
    return this.close(showing, atMs, true);
  }

  private close(showing: OpenShowing, atMs: number, closed: boolean): JumpShown {
    this.open = null;
    const { first, came, last } = showing;
    const sum = (of: (frame: ViewFrame) => number) =>
      Math.round(came.reduce((total, frame) => total + of(frame), 0));
    return {
      atMs: first.clockMs,
      shownMs: Math.round(atMs - first.atMs),
      atEndMs: Math.round(showing.atEndMs),
      closed,
      live: showing.live,
      up: showing.left?.up ?? false,
      turnedUp: showing.left?.turnedUp ?? false,
      turnedDown: showing.left?.turnedDown ?? false,
      written: sum((frame) => frame.written),
      read: sum(readerScroll),
      fromEnd: Math.round(fromEnd(first)),
      farthest: Math.round(showing.farthest),
      fromEndAfter: Math.round(fromEnd(last)),
      rowsAfter: sum((frame) => frame.rowsAfter),
      listChange: sum((frame) => frame.listChange),
      viewChange: sum((frame) => frame.viewChange),
      input: first.input,
      inputAgoMs: Math.round(first.inputAgoMs),
      openForMs: Math.round(first.openForMs),
    };
  }
}
