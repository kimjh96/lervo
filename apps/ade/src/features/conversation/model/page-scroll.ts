import type { PageFrame, PageScroll, PageWheel } from "../../../ports";

/** The most frames and wheel events one scroll holds; the shell takes no more. */
const MOST = 2048;

type At<T> = Omit<T, "atMs"> & { readonly at: number };

/** Gathers what the page did from a scroll's first wheel event until the view rests. */
export class PageScrollRun {
  private wheels: PageWheel[] = [];
  private frames: PageFrame[] = [];
  private began: number | null = null;
  private startedAtMs = 0;
  private uncounted = 0;

  /** Takes a wheel event; the first begins the scroll. `clockMs` is the time of day at `at`. */
  wheel({ at, ...wheel }: At<PageWheel>, clockMs: number): void {
    if (this.began === null) {
      this.began = at;
      this.startedAtMs = clockMs;
    }
    this.add(this.wheels, { atMs: at - this.began, ...wheel });
  }

  /** Takes a painted frame; one that no wheel event came before belongs to no scroll. */
  frame({ at, ...frame }: At<PageFrame>): void {
    if (this.began !== null) this.add(this.frames, { atMs: at - this.began, ...frame });
  }

  /** Ends the scroll as the view rests, and returns it when one was under way. */
  rest(): PageScroll | null {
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
