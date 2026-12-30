import { afterEach, describe, expect, it, vi } from "vitest";

import { moveSpace } from "../src/motion/space";

/** How long the row opens, in ms. */
const OPENS_MS = 200;

/**
 * A row 40 px tall whose content the test resizes, with the browser's parts the move uses. Its easing
 * is even, so the time it is at tells how far it has opened.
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
  /** The height on screen: its content's own without keyframes, or the move's at its time. */
  const height = () => {
    const [from, to] = page.frames.map((frame) => Number.parseFloat(String(frame["height"])));
    if (from === undefined || to === undefined) return page.natural;
    return from + (to - from) * (animation.currentTime / OPENS_MS);
  };
  /** The row's margin on screen at one of its sides, in a list whose gap opens with it. */
  const margin = (side: "marginBlockStart" | "marginBlockEnd") => {
    const [from = 0, to = 0] = page.frames.map((frame) => Number.parseFloat(String(frame[side])));
    return from + (to - from) * (animation.currentTime / OPENS_MS);
  };
  vi.stubGlobal("getComputedStyle", () => ({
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

  it("goes on from the size on screen to what the content grew to", () => {
    const { animation, height, heights, grow } = openingRow(true);
    expect(heights()).toEqual(["0px", "40px"]);
    animation.currentTime = OPENS_MS / 2;
    for (const natural of [80, 160]) {
      grow(natural);
      expect(height()).toBeCloseTo(20, 0);
      expect(heights()).toEqual(["0px", `${natural}px`]);
    }
    expect(animation.currentTime).toBeCloseTo((OPENS_MS * 20) / 160, 0);
  });

  it("grows with its content at once when growth has lengthened it by as long as it lasts", () => {
    const { animation, height, heights, grow } = openingRow(true);
    // Just before it ends, each doubling takes it back by about half of its time.
    for (const natural of [80, 160, 320]) {
      animation.currentTime = OPENS_MS * 0.99;
      const shown = height();
      grow(natural);
      if (natural === 320) break;
      expect(height()).toBeCloseTo(shown, 0);
    }
    expect(heights()).toEqual(["0px", "320px"]);
    animation.currentTime = OPENS_MS * 0.99;
    grow(344);
    expect(heights()).toEqual(["24px", "344px"]);
    expect(animation.currentTime).toBe(OPENS_MS * 0.99);
  });

  it("takes the gap beside it on from where it stands too", () => {
    const { animation, margin, grow } = openingRow(true, { from: [-8, -6], to: [0, 0] });
    animation.currentTime = OPENS_MS / 2;
    const margins = () => [margin("marginBlockStart"), margin("marginBlockEnd")];
    expect(margins()).toEqual([-4, -3]);
    grow(160);
    expect(margins().map((px) => Math.round(px * 10) / 10)).toEqual([-4, -3]);
    animation.currentTime = OPENS_MS;
    expect(margins()).toEqual([0, 0]);
  });

  it("takes content that got shorter at once", () => {
    const { animation, heights, grow } = openingRow(true);
    animation.currentTime = OPENS_MS / 2;
    grow(30);
    expect(heights()).toEqual(["0px", "30px"]);
    expect(animation.currentTime).toBe(OPENS_MS / 2);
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
