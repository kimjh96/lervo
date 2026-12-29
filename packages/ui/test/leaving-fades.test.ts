// Which motions a leaving waits for (ADE motion, principle 13 and "A control's state").
import { describe, expect, it } from "vitest";

import { fadesOf, LAYER, leaveFrom, pseudoOf } from "../src/motion/leaving";
import { STRENGTH } from "../src/motion/strength-change";

/** A node as `fadesOf` walks it: whether it marks a Presence layer, and its parent. */
class FakeNode {
  readonly animations: unknown[] = [];
  constructor(
    readonly parentElement: FakeNode | null,
    private readonly layer = false,
  ) {}
  hasAttribute(name: string) {
    return this.layer && name === LAYER;
  }
  getAnimations() {
    return this.animations;
  }
}

/** A motion on a target, as WebKit reports one: a stylesheet animation or a transition. */
const motionOn = (target: FakeNode, kind: object, iterations = 1) => ({
  ...kind,
  effect: { target, getComputedTiming: () => ({ iterations }) },
});

const fadesIn = (layer: FakeNode, motions: unknown[]) => {
  layer.animations.push(...motions);
  return fadesOf(layer as unknown as Element);
};

describe("the fades a leaving waits for", () => {
  it("are its own and those of what it holds", () => {
    const layer = new FakeNode(null, true);
    const surface = new FakeNode(layer);
    const own = motionOn(layer, { animationName: "lervo-leave" });
    const glass = motionOn(surface, { animationName: "lervo-glass-close" });
    expect(fadesIn(layer, [own, glass])).toEqual([own, glass]);
  });

  it("never include a control's state transition, which the leaving's inert can cancel", () => {
    const layer = new FakeNode(null, true);
    const button = new FakeNode(layer);
    const own = motionOn(layer, { animationName: "lervo-leave" });
    const fill = motionOn(button, { transitionProperty: "background-color" });
    expect(fadesIn(layer, [own, fill])).toEqual([own]);
  });

  it("never include a status mark's change of strength, which is a change of state", () => {
    const layer = new FakeNode(null, true);
    const mark = new FakeNode(layer);
    const own = motionOn(layer, { animationName: "lervo-leave" });
    const strength = motionOn(mark, { id: STRENGTH });
    expect(fadesIn(layer, [own, strength])).toEqual([own]);
  });

  it("never include a loop, which never ends, or a nested layer's own fade", () => {
    const layer = new FakeNode(null, true);
    const nested = new FakeNode(layer, true);
    const own = motionOn(layer, { animationName: "lervo-leave" });
    const loop = motionOn(layer, { animationName: "lervo-working" }, Infinity);
    const inner = motionOn(nested, { animationName: "lervo-leave" });
    expect(fadesIn(layer, [own, loop, inner])).toEqual([own]);
  });
});

describe("a leaving that starts from what was on screen", () => {
  /** A glass layer's closing: its first keyframe is what it shows, its last one is nothing. */
  const closing = (pseudoElement: string | null) => {
    let frames: Record<string, unknown>[] = [
      { offset: 0, easing: "ease", backdropFilter: "blur(12px)", backgroundColor: "white" },
      { offset: 1, easing: "linear", backdropFilter: "blur(0)", backgroundColor: "transparent" },
    ];
    const effect = {
      pseudoElement,
      getKeyframes: () => frames,
      setKeyframes: (next: Record<string, unknown>[]) => {
        frames = next;
      },
    };
    return { animation: { effect } as unknown as Animation, frames: () => frames };
  };

  it("takes the values as its first keyframe, and keeps its timing and its end", () => {
    const glass = closing("::before");
    leaveFrom(glass.animation, { "backdrop-filter": "blur(5px)" });
    expect(glass.frames()).toEqual([
      { offset: 0, easing: "ease", backdropFilter: "blur(5px)", backgroundColor: "white" },
      { offset: 1, easing: "linear", backdropFilter: "blur(0)", backgroundColor: "transparent" },
    ]);
  });

  it("takes a property the build wrote under its prefixed name too", () => {
    const glass = closing("::before");
    const effect = glass.animation.effect as KeyframeEffect;
    effect.setKeyframes([{ webkitBackdropFilter: "blur(12px)" }, { webkitBackdropFilter: "none" }]);
    leaveFrom(glass.animation, { "-webkit-backdrop-filter": "blur(5px)" });
    expect(glass.frames()[0]).toEqual({ webkitBackdropFilter: "blur(5px)" });
  });

  it("holds a value it does not move through all of itself, under its keyframe name", () => {
    const glass = closing("::before");
    leaveFrom(glass.animation, { opacity: "0.1", "-webkit-mask-size": "4px" });
    expect(glass.frames()).toEqual([
      {
        offset: 0,
        easing: "ease",
        backdropFilter: "blur(12px)",
        backgroundColor: "white",
        opacity: "0.1",
        webkitMaskSize: "4px",
      },
      {
        offset: 1,
        easing: "linear",
        backdropFilter: "blur(0)",
        backgroundColor: "transparent",
        opacity: "0.1",
        webkitMaskSize: "4px",
      },
    ]);
  });

  it("tells a layer an element draws under what it holds from the element itself", () => {
    expect(pseudoOf(closing("::before").animation)).toBe("::before");
    expect(pseudoOf(closing(null).animation)).toBeNull();
    expect(pseudoOf({ effect: null } as unknown as Animation)).toBeNull();
  });
});
