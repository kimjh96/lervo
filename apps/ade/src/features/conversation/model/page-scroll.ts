import type { PageFrame, PageScroll, PageWheel } from "../../../ports";

/** The most frames and wheel events one scroll holds; the shell takes no more. */
const MOST = 2048;

/**
 * How long after the last wheel event a scroll is over, as in the shell's own record of it
 * (`apps/ade/scroll-frames/src/scroll.rs`), so that both hold the same flicks.
 */
const REST_MS = 400;

type At<T> = Omit<T, "atMs"> & { readonly at: number };

/**
 * Gathers what the page did from a scroll's first wheel event until the wheel rests. A list that
 * grows meanwhile keeps no scroll open.
 */
export class PageScrollRun {
  private wheels: PageWheel[] = [];
  private frames: PageFrame[] = [];
  private began: number | null = null;
  private lastWheel = 0;
  private startedAtMs = 0;
  private uncounted = 0;

  /** Takes a wheel event; the first begins the scroll. `clockMs` is the time of day at `at`. */
  wheel({ at, ...wheel }: At<PageWheel>, clockMs: number): void {
    if (this.began === null) {
      this.began = at;
      this.startedAtMs = clockMs;
    }
    this.lastWheel = at;
    this.add(this.wheels, { atMs: at - this.began, ...wheel });
  }

  /** Whether a scroll is under way, whose frames are still to come. */
  get turning(): boolean {
    return this.began !== null;
  }

  /**
   * Takes a painted frame, and returns the scroll when this frame ended it. A frame that no wheel
   * event came before belongs to no scroll.
   */
  frame({ at, ...frame }: At<PageFrame>): PageScroll | null {
    if (this.began === null) return null;
    this.add(this.frames, { atMs: at - this.began, ...frame });
    return at - this.lastWheel < REST_MS ? null : this.end();
  }

  /** Ends the scroll, and returns it when one was under way. */
  end(): PageScroll | null {
    if (this.began === null) return null;
    const { startedAtMs, wheels, frames, uncounted } = this;
    this.began = null;
    this.wheels = [];
    this.frames = [];
    this.uncounted = 0;
    return { startedAtMs, wheels, frames, uncounted };
  }

  private add<T>(kept: T[], one: T): void {
    if (kept.length < MOST) kept.push(one);
    else this.uncounted += 1;
  }
}
