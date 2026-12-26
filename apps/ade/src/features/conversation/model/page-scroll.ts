import type { PageFrame, PageScroll, PageWheel, ScrollLimits } from "../../../ports";

type At<T> = Omit<T, "atMs"> & { readonly at: number };

/**
 * Gathers what the page did from a scroll's first wheel event until the wheel rests. A list that
 * grows meanwhile keeps no scroll open.
 */
export class PageScrollRun {
  private readonly limits: ScrollLimits;
  private wheels: PageWheel[] = [];
  private frames: PageFrame[] = [];
  private began: number | null = null;
  private lastWheel = 0;
  private startedAtMs = 0;
  private uncounted = 0;

  constructor(limits: ScrollLimits) {
    this.limits = limits;
  }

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
    return at - this.lastWheel < this.limits.restMs ? null : this.end();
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
    if (kept.length < this.limits.most) kept.push(one);
    else this.uncounted += 1;
  }
}
