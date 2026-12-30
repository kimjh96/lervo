import { afterEach, describe, expect, it, vi } from "vitest";

import { moveSpace } from "../src/motion/space";

/** A row 40 px tall whose content the test resizes, with the browser's parts the move uses. */
function openingRow(grows: boolean) {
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
    effect: { setKeyframes: (frames: Keyframe[]) => (page.frames = frames) },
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
  vi.stubGlobal("getComputedStyle", () => ({
    boxSizing: "border-box",
    height: `${page.natural}px`,
  }));
  const element = {
    children: [child],
    style: { setProperty() {}, removeProperty() {} },
    getBoundingClientRect: () => ({ height: page.natural }),
    animate: (frames: Keyframe[]) => {
      page.frames = frames;
      return animation;
    },
  };
  moveSpace(element as unknown as HTMLElement, {
    axis: "block",
    from: 0,
    to: 40,
    duration: 200,
    hold: false,
    grows,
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
    heights,
  };
}

describe("content that changes its size while its space opens", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("adds what the content grew by to the whole move, counted from the first target", () => {
    const { page, heights } = openingRow(true);
    expect(heights()).toEqual(["0px", "40px"]);
    for (const [natural, shown] of [
      [64, ["24px", "64px"]],
      [88, ["48px", "88px"]],
      [30, ["0px", "30px"]],
    ] as const) {
      page.natural = natural;
      page.told();
      page.next();
      expect(heights()).toEqual(shown);
    }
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
