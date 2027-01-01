import { afterEach, describe, expect, it, vi } from "vitest";

import { motion } from "@lervo/design-tokens";
import { layersOf, movesItsSpace, moveSpace, resizeMove, spaceStep } from "../src/motion/space";
import { sizeOf } from "../src/motion/space-size";

/** An element whose style and animation the test reads, without a DOM. */
function element(width = 0) {
  const style = new Map<string, string>();
  const listeners = new Map<string, () => void>();
  const animation = {
    playState: "running",
    addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
    cancel: () => {
      animation.playState = "idle";
      listeners.get("cancel")?.();
    },
  };
  const fake = {
    style: {
      setProperty: (name: string, value: string) => style.set(name, value),
      removeProperty: (name: string) => style.delete(name),
    },
    animate: () => animation,
    getBoundingClientRect: () => ({ width }),
  };
  return { style, animation, element: fake as unknown as HTMLElement };
}

/** An element drawn at `scale`, whose computed style answers with `style`. */
function drawnAt(scale: number, style: Record<string, string>, size = 46) {
  vi.stubGlobal("getComputedStyle", () => ({ boxSizing: "border-box", ...style }));
  const box = { width: size * scale, height: size * scale };
  return { getBoundingClientRect: () => box } as unknown as Element;
}

afterEach(() => vi.unstubAllGlobals());

describe("an element's size", () => {
  it("is the one it is laid out at, whatever scale it is drawn at", () => {
    const field = drawnAt(0.98, { height: "46px", width: "120px" });
    expect(sizeOf(field, "block")).toBe(46);
    expect(sizeOf(field, "inline")).toBe(120);
  });

  it("holds the padding and the border of a content box", () => {
    const line = drawnAt(1, {
      boxSizing: "content-box",
      height: "20px",
      width: "100px",
      paddingTop: "4px",
      paddingBottom: "6px",
      borderTopWidth: "1px",
      borderBottomWidth: "0px",
      paddingLeft: "8px",
      paddingRight: "8px",
    });
    expect(sizeOf(line, "block")).toBe(31);
    expect(sizeOf(line, "inline")).toBe(116);
  });

  it("is the one it is drawn at in a line of text, and nothing when it is not displayed", () => {
    expect(sizeOf(drawnAt(1, { height: "auto" }, 18), "block")).toBe(18);
    expect(sizeOf(drawnAt(1, { height: "40px" }, 0), "block")).toBe(0);
  });
});

describe("space motion", () => {
  it("reads a place's shown and leaving layers", () => {
    expect(layersOf("")).toEqual({ current: null, leaving: [] });
    expect(layersOf("old- new+")).toEqual({ current: "new", leaving: ["old"] });
  });

  it("opens an empty place, closes it after its last content, and resizes between contents", () => {
    expect(spaceStep("", "content+")).toBe("open");
    expect(spaceStep("content+", "content-")).toBe("close");
    expect(spaceStep("wait+", "wait- result+")).toBe("resize");
    expect(spaceStep("wait- result+", "result+")).toBe("settle");
  });

  it("resizes when content returns while the old content still leaves", () => {
    expect(spaceStep("content-", "content+")).toBe("resize");
    expect(spaceStep("a-", "a- b+")).toBe("resize");
  });

  it("moves nothing when the shown content only changes its own nodes, or nothing is shown", () => {
    expect(spaceStep("content+", "content+")).toBe("none");
    expect(spaceStep("content-", "")).toBe("none");
    expect(spaceStep("", "")).toBe("none");
  });

  it("tells whether an element's space still moves", () => {
    const row = element();
    expect(movesItsSpace(row.element)).toBe(false);
    moveSpace(row.element, { axis: "block", from: 0, to: 40, duration: 200, hold: false });
    expect(movesItsSpace(row.element)).toBe(true);
    row.animation.cancel();
    expect(movesItsSpace(row.element)).toBe(false);
  });

  it("clips only the axis that moves, so a working mark's ring stays whole while a place closes", () => {
    for (const [axis, clipped] of [
      ["inline", "overflow-x"],
      ["block", "overflow-y"],
    ] as const) {
      const place = element();
      moveSpace(place.element, { axis, from: 40, to: 0, duration: 200, hold: true });
      expect([...place.style]).toEqual([[clipped, "clip"]]);
      place.animation.cancel();
      expect(place.style.size).toBe(0);
    }
  });

  it("holds a space that already has its new size while old content would lay out larger", () => {
    vi.stubGlobal("getComputedStyle", () => ({ boxSizing: "border-box", width: "90px" }));
    const same = { axis: "inline", from: 54, duration: 160 } as const;
    const larger = element(90);
    expect(moveSpace(larger.element, { ...same, to: 54, hold: true })).not.toBeNull();
    expect([...larger.style]).toEqual([["overflow-x", "clip"]]);
    expect(moveSpace(element(90).element, { ...same, to: 54, hold: false })).toBeNull();
    // Nothing to hold: the place lays out at that size by itself.
    expect(moveSpace(element(90).element, { ...same, from: 90, to: 90, hold: true })).toBeNull();
  });

  it("keeps the width of what a line's place holds until the move ends", () => {
    const place = element();
    const words = element(120);
    vi.stubGlobal("getComputedStyle", () => ({ boxSizing: "border-box", width: "120px" }));
    moveSpace(place.element, {
      axis: "inline",
      from: 0,
      to: 120,
      duration: 200,
      hold: false,
      keeps: [words.element],
    });
    expect([...words.style]).toEqual([["min-width", "120px"]]);
    place.animation.cancel();
    expect(words.style.size).toBe(0);
  });

  it("keeps the clipping for the move that replaced a cancelled one", () => {
    // A browser reports a cancelled animation later, after the next move has begun.
    const style = new Map<string, string>();
    const reports: (() => void)[] = [];
    const fake = {
      style: {
        setProperty: (name: string, value: string) => style.set(name, value),
        removeProperty: (name: string) => style.delete(name),
      },
      animate: () => ({
        addEventListener: (type: string, listener: () => void) => {
          if (type === "cancel") reports.push(listener);
        },
      }),
    } as unknown as HTMLElement;
    moveSpace(fake, { axis: "inline", from: 18, to: 0, duration: 200, hold: true });
    moveSpace(fake, { axis: "inline", from: 9, to: 18, duration: 200, hold: false });
    reports[0]?.();
    expect([...style]).toEqual([["overflow-x", "clip"]]);
    reports[1]?.();
    expect(style.size).toBe(0);
  });

  it("moves a place's height over leave when its own content changes it, and not otherwise", () => {
    expect(resizeMove(null, 52)).toBeNull();
    expect(resizeMove(28, 28.2)).toBeNull();
    expect(resizeMove(28, 52)).toEqual({
      axis: "block",
      from: 28,
      to: 52,
      duration: motion.leaveMs,
      hold: false,
    });
    expect(resizeMove(52, 28)).toMatchObject({ from: 52, to: 28, duration: motion.leaveMs });
  });
});
