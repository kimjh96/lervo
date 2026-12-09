import { describe, expect, it } from "vitest";

import { motion } from "@lervo/design-tokens";
import { layersOf, moveSpace, resizeMove, spaceStep } from "../src/motion/space";

/** An element whose style and animation the test reads, without a DOM. */
function element() {
  const style = new Map<string, string>();
  const listeners = new Map<string, () => void>();
  const animation = {
    addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
    cancel: () => listeners.get("cancel")?.(),
  };
  const fake = {
    style: {
      setProperty: (name: string, value: string) => style.set(name, value),
      removeProperty: (name: string) => style.delete(name),
    },
    animate: () => animation,
  };
  return { style, animation, element: fake as unknown as HTMLElement };
}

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

  it("holds a place shut that starts closing before it opened, and skips a still move", () => {
    // A mark that arrives and leaves before a frame reads its opening's width, 0, as where it
    // closes from: the 0 -> 0 close must still hold it shut until it unmounts (Mira, pli_a17f07ea).
    const moves: unknown[] = [];
    const fake = {
      style: { setProperty: () => undefined, removeProperty: () => undefined },
      animate: (keyframes: unknown) => {
        moves.push(keyframes);
        return { addEventListener: () => undefined, cancel: () => undefined };
      },
    } as unknown as HTMLElement;
    expect(
      moveSpace(fake, { axis: "inline", from: 0, to: 0, duration: 200, hold: true }),
    ).not.toBeNull();
    expect(moves).toEqual([[{ width: "0px" }, { width: "0px" }]]);
    expect(
      moveSpace(fake, { axis: "inline", from: 18, to: 18, duration: 200, hold: false }),
    ).toBeNull();
    const margins = { from: [-6, 0] as const, to: [0, 0] as const };
    expect(
      moveSpace(fake, { axis: "inline", from: 18, to: 18, duration: 200, hold: false, margins }),
    ).not.toBeNull();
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
