import type { JumpShown } from "../../../ports";
import { readerScroll, type ViewFrame } from "./view-moves";

/** What came this long before the button showed is told with it. */
const BEFORE_MS = 250;

/** What a painted frame showed of "Jump to latest", and where it left the view. */
export interface JumpFrame {
  /** Whether the button was drawn, also while it left. */
  readonly shown: boolean;
  /** Whether the frame left the view standing at the list's end. */
  readonly atEnd: boolean;
}

/** The button while it shows. */
interface OpenShowing {
  readonly first: ViewFrame;
  readonly came: readonly ViewFrame[];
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

  /** Takes a frame, and returns the showing it ended, if any. */
  take(frame: ViewFrame, { shown, atEnd }: JumpFrame): JumpShown | null {
    while (this.recent[0] !== undefined && frame.atMs - this.recent[0].atMs > BEFORE_MS)
      this.recent.shift();
    this.recent.push(frame);
    const showing = this.open;
    if (showing === null) {
      if (shown)
        this.open = {
          first: frame,
          came: [...this.recent],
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
      live: came.some((frame) => frame.live),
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
