import { afterEach, describe, expect, it, vi } from "vitest";

import { moveSpace } from "../src/motion/space";

/** How long the row opens, in ms. */
const OPENS_MS = 200;

/**
 * A row 40 px tall whose content the test resizes, with the browser's parts the move uses. Its easing
 * is even, so the time it is at tells how far it has gone.
 */
function openingRow(grows: boolean, margins?: Parameters<typeof moveSpace>[1]["margins"]) {
  class Part {}
  const child = new Part();
  const watched = new Set<unknown>();
  const page = {
    natural: 40,
    frames: [] as Keyframe[],
    told: () => {},
    joined: (_: Part) => {},
    next: () => {},
  };
  const ends = new Map<string, (() => void)[]>();
  const animation = {
    playState: "running",
    currentTime: 0,
    effect: {
      setKeyframes: (frames: Keyframe[]) => (page.frames = frames),
      getKeyframes: () => page.frames,
      getComputedTiming: () => ({ progress: animation.currentTime / OPENS_MS }),
    },
    addEventListener: (type: string, listener: () => void) =>
      ends.set(type, [...(ends.get(type) ?? []), listener]),
    cancel: () => {
      animation.playState = "idle";
      for (const listener of ends.get("cancel") ?? []) listener();
    },
  };
  const disconnected = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(told: () => void) {
        page.told = told;
      }
      observe(part: unknown) {
        watched.add(part);
      }
      disconnect = disconnected;
    },
  );
  vi.stubGlobal("Element", Part);
  vi.stubGlobal(
    "MutationObserver",
    class {
      constructor(changed: (changes: { addedNodes: unknown[] }[]) => void) {
        page.joined = (part) => changed([{ addedNodes: [{}, part] }]);
      }
      observe() {}
      disconnect = disconnected;
    },
  );
  vi.stubGlobal("requestAnimationFrame", (next: () => void) => (page.next = next));
  /** What the move's keyframes give a property at its time, or nothing without keyframes. */
  const moving = (property: string) => {
    const at = animation.currentTime / OPENS_MS;
    const stops = page.frames.map((frame, index) => ({
      offset: frame.offset ?? index / (page.frames.length - 1),
      px: Number.parseFloat(String(frame[property] ?? 0)),
    }));
    const next = stops.findIndex(({ offset }) => offset >= at);
    const [from, to] = [stops[Math.max(0, next - 1)], stops[next]];
    if (from === undefined || to === undefined) return undefined;
    const way = to.offset === from.offset ? 1 : (at - from.offset) / (to.offset - from.offset);
    return from.px + (to.px - from.px) * way;
  };
  /** The height on screen: its content's own without keyframes, or the move's at its time. */
  const height = () => moving("height") ?? page.natural;
  /** The row's margin on screen at one of its sides, in a list whose gap opens with it. */
  const margin = (side: "marginBlockStart" | "marginBlockEnd") => moving(side) ?? 0;
  vi.stubGlobal("getComputedStyle", () => ({
    boxSizing: "border-box",
    height: `${height()}px`,
    marginBlockStart: `${margin("marginBlockStart")}px`,
    marginBlockEnd: `${margin("marginBlockEnd")}px`,
  }));
  const element = {
    children: [child],
    style: { setProperty() {}, removeProperty() {} },
    getBoundingClientRect: () => ({ height: height() }),
    animate: (frames: Keyframe[]) => {
      page.frames = frames;
      return animation;
    },
  };
  moveSpace(element as unknown as HTMLElement, {
    axis: "block",
    from: 0,
    to: 40,
    duration: OPENS_MS,
    hold: false,
    grows,
    ...(margins === undefined ? {} : { margins }),
  });
  const heights = () => page.frames.map(({ height }) => height);
  return {
    page,
    animation,
    child,
    watched,
    join: () => {
      const part = new Part();
      page.joined(part);
      return part;
    },
    disconnected,
    height,
    margin,
    heights,
    /** Gives the content a height, and tells of it on the next frame. */
    grow: (natural: number) => {
      page.natural = natural;
      page.told();
      page.next();
    },
  };
}

describe("content that changes its size while its space opens", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("goes on from the size on screen to what the content grew to, and ends when it would have", () => {
    const { animation, height, heights, grow } = openingRow(true);
    expect(heights()).toEqual(["0px", "40px"]);
    animation.currentTime = OPENS_MS / 2;
    grow(80);
    expect(height()).toBe(20);
    expect(animation.currentTime).toBe(OPENS_MS / 2);
    animation.currentTime = OPENS_MS * 0.75;
    expect(height()).toBe(50);
    grow(170);
    expect(height()).toBe(50);
    animation.currentTime = OPENS_MS;
    expect(height()).toBe(170);
  });

  it("takes the gap beside it on from where it stands too", () => {
    const { animation, margin, grow } = openingRow(true, { from: [-8, -6], to: [0, 0] });
    const margins = () => [margin("marginBlockStart"), margin("marginBlockEnd")];
    animation.currentTime = OPENS_MS / 2;
    expect(margins()).toEqual([-4, -3]);
    grow(160);
    expect(margins()).toEqual([-4, -3]);
    animation.currentTime = OPENS_MS;
    expect(margins().map(Math.abs)).toEqual([0, 0]);
  });

  it("goes on to content that got shorter too", () => {
    const { animation, height, grow } = openingRow(true);
    animation.currentTime = OPENS_MS / 2;
    grow(30);
    expect(height()).toBe(20);
    animation.currentTime = OPENS_MS;
    expect(height()).toBe(30);
  });

  it("goes back to the size it began with when its content does", () => {
    const { animation, height, grow } = openingRow(true);
    animation.currentTime = OPENS_MS / 2;
    grow(80);
    grow(40);
    animation.currentTime = OPENS_MS;
    expect(height()).toBe(40);
  });

  it("keeps its way when its content is told of at the size it has", () => {
    const { animation, heights, grow } = openingRow(true);
    animation.currentTime = OPENS_MS / 2;
    grow(40);
    expect(heights()).toEqual(["0px", "40px"]);
  });

  it("watches what joins while the space opens, beside what was there from the start", () => {
    const { child, watched, join } = openingRow(true);
    expect([...watched]).toEqual([child]);
    const part = join();
    expect([...watched]).toEqual([child, part]);
  });

  it("leaves a move that ended, and one that does not open, as they are", () => {
    const ended = openingRow(true);
    ended.page.natural = 64;
    ended.page.told();
    ended.animation.cancel();
    ended.page.next();
    expect(ended.heights()).toEqual(["0px", "40px"]);
    expect(ended.disconnected).toHaveBeenCalledTimes(2);

    const closing = openingRow(false);
    closing.page.natural = 64;
    closing.page.told();
    closing.page.next();
    expect(closing.heights()).toEqual(["0px", "40px"]);
  });
});
