import type { LateLine, LinesCounted } from "../../../ports";
import type { LineStep, WentIn } from "./waiting-lines";

/** How many lines come before their count is recorded, so an app that is killed loses fewer. */
const COUNTED_AT = 100;

/** A line that waits: when it came, and what is known of it then. */
type Waiting = Pick<LateLine, "atMs" | "lateMs" | "arrived" | "own"> & { readonly since: number };

/** What the list knows of a line as it comes. */
export interface LineCame {
  /** When the line was made, or null where nothing tells. */
  readonly madeAtMs: number | null;
  /** Whether it came live while the person watched; otherwise a page brought it. */
  readonly arrived: boolean;
  /** Whether it is the person's own message, which stood at the end until its copy came. */
  readonly own: boolean;
}

/** What to record. */
export interface LinesTold {
  readonly late: readonly LateLine[];
  readonly counted: LinesCounted | null;
}

/** `now` spans on the page's own clock, `clockMs` is the time of day. */
export interface Moment {
  readonly now: number;
  readonly clockMs: number;
}

/**
 * Judges what to record of the lines that come into an open conversation (Lervo ADE rooms, "The
 * record of late lines"): each that came late once it is in, and how many came in all. It holds
 * times and flags, never a word or an identifier of a line.
 */
export class LateLines {
  private readonly waiting = new Map<string, Waiting>();
  private arrived = 0;
  private read = 0;

  take(
    steps: readonly LineStep[],
    cameOf: (row: string) => LineCame,
    { now, clockMs }: Moment,
  ): LinesTold {
    const late: LateLine[] = [];
    for (const { row, went } of steps) {
      const waited = this.waiting.get(row);
      if (waited !== undefined) {
        this.waiting.delete(row);
        late.push(entry(waited, went, now));
        continue;
      }
      const { madeAtMs, arrived, own } = cameOf(row);
      if (arrived) this.arrived += 1;
      else this.read += 1;
      if (went === "last") continue;
      const lateMs = madeAtMs === null ? null : Math.max(0, clockMs - madeAtMs);
      const came = { atMs: clockMs, lateMs, arrived, own, since: now };
      if (went === "waits") this.waiting.set(row, came);
      else late.push(entry(came, went, now));
    }
    const full = this.arrived + this.read >= COUNTED_AT;
    return { late, counted: full ? this.count(clockMs) : null };
  }

  /** What is left to record as the conversation closes, with the lines that still wait. */
  end({ now, clockMs }: Moment): LinesTold {
    const late = [...this.waiting.values()].map((waited) => entry(waited, "gone", now));
    this.waiting.clear();
    return { late, counted: this.arrived + this.read > 0 ? this.count(clockMs) : null };
  }

  private count(atMs: number): LinesCounted {
    const { arrived, read } = this;
    this.arrived = this.read = 0;
    return { atMs, arrived, read };
  }
}

function entry({ since, ...came }: Waiting, went: WentIn, now: number): LateLine {
  if (went === "last" || went === "waits") throw new Error("a line in the list went in once");
  return { ...came, waitedMs: Math.round(now - since), went };
}
